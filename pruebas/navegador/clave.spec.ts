// SPDX-License-Identifier: GPL-3.0-or-later
// La página de la clave (src/editor/clave.html, clave-vista.ts y clave.ts; ADR-0017) en Chromium y
// Firefox, con el WASM de mae-crypto de verdad y el demonio de mentira (pruebas/comun/
// vinculacion-falsa.ts, contestando /__falso/identity/* desde la prueba): generar, vincular (la firma la
// comprueba la prueba en Node, como el demonio), guardar la copia (la frase con su suelo y su
// confirmación; los campos, vacíos después), confirmar, olvidar y abrir la copia (con otra frase o
// alterada, no). Todo por sus nombres accesibles y, lo principal, con el teclado. Y en todo el flujo
// nadie escribe en localStorage, sessionStorage, IndexedDB, la caché ni las cookies; el enlace de la
// copia no se revoca hasta mucho después de la descarga (o al salir). Y las salidas: olvidar con una
// vinculación colgada (y, si ya se presentó, que pudo hacerse), la clave olvidada al salir de la
// página (también si forget y dispose fallan) y tras diez minutos sin actividad (la de un script no
// cuenta), dicho.
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { huellaDeLinea } from "../../desarrollo/entorno";
import { guardarCopia } from "./clave-pasos";
import { DemonioDeVinculacion } from "../comun/vinculacion-falsa";
import { AUDIENCIA, SESION } from "./clave-comun";

// INACTIVIDAD_MS y SI_SE_VINCULO (src/editor/clave.ts) y VIDA_ENLACE_COPIA_MS (clave-vista.ts),
// escritos aquí: esos módulos importan mae-crypto, que solo resuelve Vite. Sus valores los fija
// clave.test.ts.
const INACTIVIDAD_MS = 10 * 60_000;
const VIDA_ENLACE_COPIA_MS = 60_000;
const SI_SE_VINCULO = "si la vinculación llegó a hacerse, un administrador tiene que desvincularla";

// Una frase sintética de las pruebas: se busca en lo que sale de la página, nunca se imprime.
const FRASE = "una frase de prueba larga";

/** Lo que la página toque de los almacenes, apuntado antes de que cargue nada. */
async function espiarAlmacenes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const tocados: string[] = [];
    const revocados: string[] = [];
    Object.assign(globalThis, { __tocados: tocados, __revocados: revocados });
    const revocar = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (u: string) => {
      revocados.push(u);
      revocar(u);
    };
    const espiar = (o: object, nombre: string, metodos: string[]) => {
      for (const m of metodos) {
        const f = (o as Record<string, unknown>)[m];
        if (typeof f !== "function") continue;
        (o as Record<string, unknown>)[m] = function (this: unknown, ...a: unknown[]) {
          tocados.push(`${nombre}.${m}`);
          return (f as (...x: unknown[]) => unknown).apply(this, a);
        };
      }
    };
    espiar(Storage.prototype, "Storage", ["setItem", "getItem", "removeItem", "clear", "key"]);
    espiar(IDBFactory.prototype, "indexedDB", ["open", "deleteDatabase"]);
    if (typeof CacheStorage !== "undefined") {
      espiar(CacheStorage.prototype, "caches", ["open", "put", "match", "keys"]);
    }
    const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
    Object.defineProperty(Document.prototype, "cookie", {
      configurable: true,
      get(this: Document) {
        tocados.push("cookie.get");
        return cookie?.get?.call(this) as string;
      },
      set(this: Document, v: string) {
        tocados.push("cookie.set");
        cookie?.set?.call(this, v);
      },
    });
  });
}

/** El demonio de mentira detrás de /__falso/identity/*. */
async function demonioFalso(page: Page): Promise<DemonioDeVinculacion> {
  const d = new DemonioDeVinculacion(SESION.iss, SESION.sub, AUDIENCIA);
  await page.route("**/__falso/identity/challenge", async (r) => {
    const cuerpo = r.request().postDataJSON() as { fingerprint: string };
    await r.fulfill({ status: 200, json: d.reto(cuerpo.fingerprint) });
  });
  await page.route("**/__falso/identity/bind", async (r) => {
    const n = d.vincular(r.request().postDataJSON() as Record<string, unknown>);
    await r.fulfill({ status: n.estado, json: n.cuerpo });
  });
  return d;
}

async function abrir(page: Page): Promise<void> {
  await page.goto("/pruebas/navegador/pagina-clave.html");
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
}

const boton = (page: Page, nombre: string) =>
  page.getByRole("button", { name: nombre, exact: true });

test("generar, guardar la copia, vincular (solo con la copia guardada), olvidar y abrirla, con el teclado; nada en los almacenes", async ({
  page,
}, info) => {
  await espiarAlmacenes(page);
  const d = await demonioFalso(page);
  await abrir(page);
  const estado = page.getByRole("status");
  const alerta = page.getByRole("alert");

  // Generar: la etiqueta y el botón, por el teclado.
  await page.getByLabel("Etiqueta").fill("portatil");
  await page.getByLabel("Etiqueta").press("Tab");
  await expect(boton(page, "Generar la clave")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(estado).toContainText("Clave generada");
  const huella = (await page.locator("#clave-huella").textContent()) ?? "";
  expect(huella).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  const publica = (await page.locator("#clave-publica").textContent()) ?? "";
  expect(publica).toMatch(/^mae-ed25519 [A-Za-z0-9+/]{43}= portatil$/);
  expect(huellaDeLinea(publica)).toBe(huella);
  // El foco, al paso siguiente (la copia); sin copia no se olvida ni se vincula (y se dice por qué).
  await expect(page.locator("#h-copia")).toBeFocused();
  await expect(boton(page, "Olvidar la clave")).toBeDisabled();
  await expect(boton(page, "Generar la clave")).toBeDisabled();
  await expect(boton(page, "Vincular a mi cuenta")).toBeDisabled();
  await expect(page.locator("#clave-vinculacion")).toContainText("Primero guarda su copia");
  expect(d.vinculadas.size).toBe(0);

  // La frase: con menos del suelo, o sin coincidir, no hay copia; los campos se vacían igual.
  let descargas = 0;
  page.on("download", () => descargas++);
  const frase = page.getByLabel("Frase de la copia");
  const otra = page.getByLabel("Repite la frase");
  await frase.fill("x".repeat(11));
  await otra.fill("x".repeat(11));
  await boton(page, "Descargar la copia").click();
  await expect(alerta).toContainText("al menos 12 caracteres");
  await expect(frase).toHaveValue("");
  await expect(otra).toHaveValue("");
  await frase.fill(FRASE);
  await otra.fill(`${FRASE}!`);
  await boton(page, "Descargar la copia").click();
  await expect(alerta).toContainText("no coinciden");
  expect(descargas).toBe(0);

  // La copia: el sobre v1 de mae-crypto, con la huella, sin la frase.
  await frase.fill(FRASE);
  await otra.fill(FRASE);
  const descarga = page.waitForEvent("download");
  await boton(page, "Descargar la copia").click();
  const fichero = info.outputPath(
    (await descarga).suggestedFilename().replace(/[^A-Za-z0-9.-]/g, "_"),
  );
  await (await descarga).saveAs(fichero);
  expect((await descarga).suggestedFilename()).toBe("clave-mae-portatil.json");
  // El enlace de la copia sigue ahí después de descargarla: revocarlo en seguida puede cancelar la
  // descarga en algunos navegadores.
  const revocados = () =>
    page.evaluate(() => (globalThis as unknown as { __revocados: string[] }).__revocados);
  expect(await revocados()).toEqual([]);
  const texto = readFileSync(fichero, "utf8");
  const sobre = JSON.parse(texto) as Record<string, unknown>;
  expect([sobre["v"], sobre["kdf"], sobre["fingerprint"]]).toEqual([1, "argon2id", huella]);
  expect(texto.includes(FRASE)).toBe(false);
  await expect(frase).toHaveValue("");
  await expect(otra).toHaveValue("");

  // Confirmar que se guardó (con el teclado): el foco, a vincular.
  const guardada = page.getByLabel("He guardado la copia y sé su frase");
  await expect(guardada).toBeFocused();
  await page.keyboard.press("Space");
  await expect(guardada).toBeChecked();
  await expect(estado).toContainText("Ahora, vincula la clave a tu cuenta");
  await expect(page.locator("#h-vincular")).toBeFocused();

  // Vincular: el demonio de mentira comprueba la firma sobre el texto del reto.
  await boton(page, "Vincular a mi cuenta").focus();
  await page.keyboard.press("Enter");
  await expect(estado).toContainText("Clave vinculada");
  await expect(estado).toContainText("su propietario tiene que darte de alta");
  expect(d.vinculadas.get(`${SESION.iss} ${SESION.sub}`)).toBe(huella);
  await expect(boton(page, "Vincular a mi cuenta")).toBeDisabled();
  await expect(page.locator("#h-listo")).toBeFocused();
  // Vinculada (y con copia), no se descarta sin copia.
  await expect(boton(page, "Descartar la clave sin copia")).toBeHidden();

  // Olvidar.
  await expect(boton(page, "Olvidar la clave")).toBeEnabled();
  await boton(page, "Olvidar la clave").click();
  await expect(estado).toContainText("Clave olvidada");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  await expect(page.locator("#clave-datos")).toBeHidden();
  await expect(page.locator("#h-generar")).toBeFocused();

  // Abrir la copia: con otra frase, no; alterada, no; con la suya, la misma huella.
  const abrirCopia = async (ruta: string, f: string) => {
    await page.getByLabel("Fichero de la copia").setInputFiles(ruta);
    await page.getByLabel("Frase", { exact: true }).fill(f);
    await boton(page, "Abrir la copia").click();
  };
  await abrirCopia(fichero, `${FRASE}?`);
  await expect(alerta).toContainText("La frase no abre esta copia");
  await expect(page.getByLabel("Frase", { exact: true })).toHaveValue("");
  const ct = Buffer.from(String(sobre["ct"]), "base64");
  ct[3] = (ct[3] ?? 0) ^ 0x40;
  const alterada = info.outputPath("alterada.json");
  writeFileSync(alterada, JSON.stringify({ ...sobre, ct: ct.toString("base64") }));
  await abrirCopia(alterada, FRASE);
  await expect(alerta).toContainText("o la copia está alterada");
  await abrirCopia(fichero, FRASE);
  await expect(estado).toContainText("Copia abierta");
  await expect(page.locator("#clave-huella")).toHaveText(huella);
  await expect(alerta).toHaveText("");

  // Rebind: otra clave (con su copia guardada) para la misma cuenta, el conflicto del demonio, dicho.
  await boton(page, "Olvidar la clave").click();
  await boton(page, "Generar la clave").click();
  await expect(estado).toContainText("Clave generada");
  await frase.fill(FRASE);
  await otra.fill(FRASE);
  const segunda = page.waitForEvent("download");
  await boton(page, "Descargar la copia").click();
  await segunda;
  await guardada.check();
  await boton(page, "Vincular a mi cuenta").click();
  await expect(alerta).toContainText(
    "Tu cuenta ya está vinculada a otra clave: la tiene que desvincular un administrador antes. (409 binding_conflict)",
  );
  await boton(page, "Olvidar la clave").click();
  await expect(estado).toContainText("Clave olvidada");

  // Los almacenes: nadie los tocó, y están vacíos.
  expect(
    await page.evaluate(() => (globalThis as unknown as { __tocados: string[] }).__tocados),
  ).toEqual([]);
  expect(
    await page.evaluate(async () => ({
      local: localStorage.length,
      sesion: sessionStorage.length,
      bases: (await indexedDB.databases()).length,
      caches: typeof caches === "undefined" ? 0 : (await caches.keys()).length,
    })),
  ).toEqual({ local: 0, sesion: 0, bases: 0, caches: 0 });
  expect(await page.context().cookies()).toEqual([]);
  expect(descargas).toBe(2);
  // Al salir de la página, los enlaces de las copias, revocados.
  expect(await revocados()).toEqual([]);
  await page.evaluate(() =>
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
  );
  expect(await revocados()).toHaveLength(2);
});

test("el enlace de la copia se revoca pasado VIDA_ENLACE_COPIA_MS, no antes", async ({ page }) => {
  await espiarAlmacenes(page);
  await page.clock.install();
  await abrir(page);
  await boton(page, "Generar la clave").click();
  await expect(page.getByRole("status")).toContainText("Clave generada");
  await page.getByLabel("Frase de la copia").fill(FRASE);
  await page.getByLabel("Repite la frase").fill(FRASE);
  const descarga = page.waitForEvent("download");
  await boton(page, "Descargar la copia").click();
  await descarga;
  await expect(page.getByRole("status")).toContainText("Copia descargada");
  const revocados = () =>
    page.evaluate(() => (globalThis as unknown as { __revocados: string[] }).__revocados);
  await page.clock.runFor(VIDA_ENLACE_COPIA_MS - 1_000);
  expect(await revocados()).toEqual([]);
  await page.clock.runFor(2_000);
  expect(await revocados()).toHaveLength(1);
});

test("descartar sin copia (sin poder vincular) y olvidar con la vinculación colgada: se puede, la cancela, y después se genera otra", async ({
  page,
}) => {
  // El demonio no contesta nunca al reto.
  await page.route("**/__falso/identity/challenge", () => undefined);
  await abrir(page);
  const estado = page.getByRole("status");

  // Descartar (sin copia): se puede; vincular sin copia, no (la vinculación va tras la copia).
  await boton(page, "Generar la clave").click();
  await expect(estado).toContainText("Clave generada");
  await expect(boton(page, "Vincular a mi cuenta")).toBeDisabled();
  await expect(boton(page, "Descartar la clave sin copia")).toBeEnabled();
  await boton(page, "Descartar la clave sin copia").click();
  await expect(estado).toContainText("Clave descartada");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  await expect(page.locator("#h-generar")).toBeFocused();

  // Olvidar (con la copia guardada) mientras se vincula.
  await boton(page, "Generar la clave").click();
  await expect(estado).toContainText("Clave generada");
  await page.getByLabel("Frase de la copia").fill(FRASE);
  await page.getByLabel("Repite la frase").fill(FRASE);
  await boton(page, "Descargar la copia").click();
  await expect(estado).toContainText("Copia descargada");
  // Recordar la copia: marcado por omisión, y su ayuda dice cuándo desmarcarlo (una decisión: esta
  // prueba la fija).
  await expect(page.getByLabel("Recordar la copia en este navegador")).toBeChecked();
  await expect(page.locator("#clave-recordar-pagina-ayuda")).toContainText(
    "Desmárcalo si este ordenador es compartido",
  );
  await page.getByLabel("He guardado la copia y sé su frase").check();
  await boton(page, "Vincular a mi cuenta").click();
  await expect(estado).toContainText("Vinculando");
  await expect(boton(page, "Olvidar la clave")).toBeEnabled();
  await boton(page, "Olvidar la clave").click();
  await expect(estado).toContainText("Clave olvidada");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  await expect(page.getByRole("alert")).toHaveText("");

  // Nada se quedó ocupado.
  await boton(page, "Generar la clave").click();
  await expect(estado).toContainText("Clave generada");
});

test("olvidar con la vinculación ya presentada y sin respuesta: se dice que pudo hacerse", async ({
  page,
}) => {
  const d = new DemonioDeVinculacion(SESION.iss, SESION.sub, AUDIENCIA);
  await page.route("**/__falso/identity/challenge", async (r) => {
    const cuerpo = r.request().postDataJSON() as { fingerprint: string };
    await r.fulfill({ status: 200, json: d.reto(cuerpo.fingerprint) });
  });
  // El demonio recibe la prueba y no contesta nunca.
  let presentada = false;
  await page.route("**/__falso/identity/bind", () => {
    presentada = true;
  });
  await abrir(page);
  const estado = page.getByRole("status");
  await boton(page, "Generar la clave").click();
  await expect(estado).toContainText("Clave generada");
  await page.getByLabel("Frase de la copia").fill(FRASE);
  await page.getByLabel("Repite la frase").fill(FRASE);
  await boton(page, "Descargar la copia").click();
  await expect(estado).toContainText("Copia descargada");
  await page.getByLabel("He guardado la copia y sé su frase").check();
  await boton(page, "Vincular a mi cuenta").click();
  await expect.poll(() => presentada).toBe(true);
  await boton(page, "Olvidar la clave").click();
  await expect(estado).toHaveText(
    `Clave olvidada: ya no está en esta página. La vinculación no tuvo respuesta: ${SI_SE_VINCULO}.`,
  );
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
});

test("si forget y dispose fallan al salir, la página enseña la clave olvidada y lo dice", async ({
  page,
}) => {
  await page.goto("/pruebas/navegador/pagina-clave.html?cripto-rota");
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  await boton(page, "Generar la clave").click();
  await expect(page.getByRole("status")).toContainText("Clave generada");
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
  });
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  await expect(page.locator("#clave-datos")).toBeHidden();
  await expect(page.getByRole("status")).toContainText("La clave se olvidó al salir de la página");
  await expect(boton(page, "Generar la clave")).toBeEnabled();
});

test("al salir de la página (pagehide, también hacia la caché de ida y vuelta) la clave se olvida, y se dice al volver", async ({
  page,
}) => {
  await abrir(page);
  await boton(page, "Generar la clave").click();
  await expect(page.getByRole("status")).toContainText("Clave generada");
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  await expect(page.locator("#clave-datos")).toBeHidden();
  await expect(page.getByRole("status")).toHaveText(
    "La clave se olvidó al salir de la página, sin copia guardada: se ha perdido. Si estaba vinculada, un administrador tiene que desvincularla.",
  );
  await expect(boton(page, "Generar la clave")).toBeEnabled();
});

test("tras diez minutos sin actividad la clave se olvida, y se dice; la actividad lo aplaza, la de un script no", async ({
  page,
}) => {
  await page.clock.install();
  await abrir(page);
  await boton(page, "Generar la clave").click();
  await expect(page.getByRole("status")).toContainText("Clave generada");
  await page.clock.runFor(INACTIVIDAD_MS - 60_000);
  await page.keyboard.press("Shift");
  await page.clock.runFor(INACTIVIDAD_MS - 1_000);
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "con-clave");
  // Lo que despacha un script (isTrusted, falso) no es actividad.
  await page.evaluate(() => {
    dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    dispatchEvent(new PointerEvent("pointerdown"));
  });
  await page.clock.runFor(2_000);
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  await expect(page.getByRole("status")).toHaveText(
    "La clave se olvidó tras 10 minutos sin actividad, sin copia guardada: se ha perdido. Si estaba vinculada, un administrador tiene que desvincularla.",
  );
});

test("un reto malicioso (otra audiencia) o caducado: no se firma, no se presenta nada, y se dice por qué", async ({
  page,
}) => {
  const d = await demonioFalso(page);
  await abrir(page);
  await boton(page, "Generar la clave").click();
  await expect(page.getByRole("status")).toContainText("Clave generada");
  await guardarCopia(page, FRASE);
  d.retoDado = { aud: "https://otro-demonio.example" };
  await boton(page, "Vincular a mi cuenta").click();
  await expect(page.getByRole("alert")).toContainText("El reto es para otro demonio");
  d.retoDado = {};
  d.vida = -5;
  await boton(page, "Vincular a mi cuenta").click();
  await expect(page.getByRole("alert")).toContainText("El reto caducó");
  expect(d.presentadas).toEqual([]);
  await expect(boton(page, "Vincular a mi cuenta")).toBeEnabled();
});

test("sin sesión no se vincula (y se dice); un fichero demasiado grande no se lee como copia", async ({
  page,
}, info) => {
  await page.goto("/pruebas/navegador/pagina-clave.html?sin-sesion");
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  const grande = info.outputPath("grande.json");
  writeFileSync(grande, `{"v":1,"x":"${"a".repeat(70 * 1024)}"}`);
  await page.getByLabel("Fichero de la copia").setInputFiles(grande);
  await page.getByLabel("Frase", { exact: true }).fill(FRASE);
  await boton(page, "Abrir la copia").click();
  await expect(page.getByRole("alert")).toHaveText(
    "El fichero pasa de 64 KiB: no es una copia de una clave.",
  );
  await boton(page, "Generar la clave").click();
  await expect(page.getByRole("status")).toContainText("Clave generada");
  await expect(boton(page, "Vincular a mi cuenta")).toBeDisabled();
  await expect(page.locator("#clave-vinculacion")).toHaveText("Entra con tu cuenta para vincular.");
  // Sin sesión, el foco va a la copia, no a vincular.
  await expect(page.locator("#h-copia")).toBeFocused();
});
