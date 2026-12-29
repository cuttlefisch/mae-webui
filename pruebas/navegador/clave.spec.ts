// SPDX-License-Identifier: GPL-3.0-or-later
// La página de la clave (src/editor/clave.html, clave-vista.ts y clave.ts; ADR-0017, enmienda del
// 2026-12-04) en Chromium y Firefox, con el WASM de mae-crypto de verdad, el demonio de mentira
// (pruebas/comun/vinculacion-falsa.ts, contestando /__falso/identity/* desde la prueba) y el
// dispositivo de pagina-clave.ts en lugar del SharedWorker:
// - «Create my key», un solo clic (también con el teclado): la clave se crea, se guarda envuelta (al
//   dispositivo solo va el cifrado, el IV y una clave AES-GCM no extraíble), se vincula (la firma la
//   comprueba el demonio de mentira), se pide a la sesión que vuelva a conectar, se espera el acceso a
//   la KB (cada diez segundos, con un tope y «Check again») y se vuelve;
// - si la vinculación falla con certeza, el registro se borra; si pudo hacerse, se queda;
// - la copia, opcional (la frase con su suelo y su confirmación; los campos, vacíos después); olvidar
//   la clave de este navegador, con un aviso que hay que confirmar; abrir una copia (con otra frase o
//   alterada, no), que se guarda en este navegador;
// - la página nunca toca localStorage, sessionStorage, IndexedDB, la caché ni las cookies (lo guarda el
//   SharedWorker); el enlace de la copia no se revoca hasta mucho después de la descarga (o al salir);
// - las salidas a medio paso: la clave se olvida al salir y tras diez minutos sin actividad (la de un
//   script no cuenta), y se dice.
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { DemonioDeVinculacion } from "../comun/vinculacion-falsa";
import { AUDIENCIA, SESION } from "./clave-comun";
import { KEY_PAGE_TEXT, KEY_TEXT } from "../../src/editor/textos-clave";

// INACTIVIDAD_MS (src/editor/clave.ts), VIDA_ENLACE_COPIA_MS, ESPERA_ACCESO_MS e INTENTOS_ACCESO
// (clave-vista.ts), escritos aquí: esos módulos importan mae-crypto, que solo resuelve Vite. Sus valores
// los fija clave.test.ts (y estas pruebas, los de la espera).
const INACTIVIDAD_MS = 10 * 60_000;
const VIDA_ENLACE_COPIA_MS = 60_000;
const ESPERA_ACCESO_MS = 10_000;
const INTENTOS_ACCESO = 30;
/** Lo que dice la página de la clave (en inglés: la página no lee el idioma elegido). */
const P = KEY_PAGE_TEXT.en;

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

async function abrir(page: Page, consulta = "?sin-vincular"): Promise<void> {
  await page.goto(`/pruebas/navegador/pagina-clave.html${consulta}`);
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
}

const boton = (page: Page, nombre: string) =>
  page.getByRole("button", { name: nombre, exact: true });

/** Lo que el dispositivo de la página de pruebas tiene guardado: las huellas. */
const guardadas = (page: Page) =>
  page.evaluate(() => [
    ...(globalThis as unknown as { __claves: Map<string, unknown> }).__claves.keys(),
  ]);
const contador = (page: Page, k: "__reconexiones" | "__volvio") =>
  page.evaluate((x) => (globalThis as unknown as Record<string, number>)[x] ?? 0, k);
const acceso = (page: Page, a: "dentro" | "sin-vincular" | "sustituida" | undefined) =>
  page.evaluate((x) => {
    (globalThis as unknown as { __cuenta: (e: object) => void }).__cuenta({ acceso: x });
  }, a);

/** Crea la clave con el botón, hasta «Waiting for access»; da su huella. */
async function crear(page: Page): Promise<string> {
  await boton(page, "Create my key").click();
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando");
  const [huella] = await guardadas(page);
  if (huella === undefined) throw new Error("no se guardó ninguna clave");
  return huella;
}

test("«Create my key», un clic con el teclado: creada, guardada envuelta (no extraíble), vinculada, la sesión otra vez, la espera del acceso y la vuelta; nada en los almacenes", async ({
  page,
}) => {
  await espiarAlmacenes(page);
  const d = await demonioFalso(page);
  await abrir(page);
  const estado = page.getByRole("status");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  // Sin pasos antes: ni frase, ni copia, ni confirmar nada. Solo el botón.
  await expect(page.locator("#clave-copia")).toBeHidden();
  await expect(page.locator("#clave-frase")).toBeHidden();
  await boton(page, "Create my key").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando");
  await expect(page.locator("#h-esperando")).toBeFocused();
  await expect(page.locator("#clave-esperando-texto")).toHaveText(P.waiting("kb-pruebas"));
  const [huella] = await guardadas(page);
  expect(huella).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  await expect(estado).toHaveText(P.created(huella ?? ""));
  // Vinculada: el demonio de mentira comprobó la firma sobre el texto del reto.
  expect(d.vinculadas.get(`${SESION.iss} ${SESION.sub}`)).toBe(huella);
  // Lo que se guardó: la clave envuelta, con su forma, y su envoltura no se puede exportar.
  const guardado = await page.evaluate(async (h) => {
    const c = (
      globalThis as unknown as {
        __claves: Map<string, { iv: Uint8Array; cifrado: Uint8Array; envoltura: CryptoKey }>;
      }
    ).__claves.get(h);
    if (c === undefined) return undefined;
    let exportada: boolean;
    try {
      await crypto.subtle.exportKey("raw", c.envoltura);
      exportada = true;
    } catch {
      exportada = false;
    }
    return {
      campos: Object.keys(c).sort(),
      iv: c.iv.length,
      cifrado: c.cifrado.length,
      extraible: c.envoltura.extractable,
      algoritmo: c.envoltura.algorithm.name,
      exportada,
    };
  }, huella ?? "");
  expect(guardado).toEqual({
    campos: ["cifrado", "envoltura", "huella", "iv", "v"],
    iv: 12,
    cifrado: 48,
    extraible: false,
    algoritmo: "AES-GCM",
    exportada: false,
  });
  // La sesión, otra vez (tras vincular), y la vuelta en cuanto hay acceso.
  expect(await contador(page, "__reconexiones")).toBe(1);
  expect(await contador(page, "__volvio")).toBe(0);
  await acceso(page, "dentro");
  await expect(estado).toHaveText(P.goingBack);
  expect(await contador(page, "__volvio")).toBe(1);

  // Los almacenes: la página no los tocó, y están vacíos.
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
});

test("la clave sola (?auto): sin el botón, solo cuando el demonio dijo sin vincular, una vez, y no sin cerrojo ni con otra pestaña creándola", async ({
  page,
}) => {
  // auto-key.ts (ADR-0017, enmienda del 2026-12-14).
  const d = await demonioFalso(page);
  // Sin saber aún si la cuenta tiene clave: nada.
  await abrir(page, "?auto");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  expect(await guardadas(page)).toEqual([]);
  expect(d.vinculadas.size).toBe(0);
  // El demonio dice identity_not_bound: sola, sin el botón, hasta la espera del acceso.
  await acceso(page, "sin-vincular");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando");
  const [huella] = await guardadas(page);
  expect(d.vinculadas.get(`${SESION.iss} ${SESION.sub}`)).toBe(huella);
  await expect(page.getByRole("status")).toHaveText(P.created(huella ?? ""));
  // Y la vuelta, como con el botón.
  await acceso(page, "dentro");
  await expect(page.getByRole("status")).toHaveText(P.goingBack);
  expect(await contador(page, "__volvio")).toBe(1);
  // Otra vez «sin vincular» en la misma visita (la desvincularon): ya no sola, el botón.
  await acceso(page, "sin-vincular");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  expect(await guardadas(page)).toHaveLength(1);

  // La página comprueba por su cuenta (autoKeyAllowed: quien lee por un grupo, una KB de solo
  // lectura, una KB que no firma) y dice que no: el botón, nada solo.
  await abrir(page, "?auto&sin-vincular&auto-denegada");
  await expect(boton(page, "Create my key")).toBeEnabled();
  expect(await guardadas(page)).toEqual([]);

  // Sin Web Locks no se sabe si otra pestaña la crea: el botón, nada solo.
  await abrir(page, "?auto&sin-vincular&sin-cerrojo");
  await expect(boton(page, "Create my key")).toBeEnabled();
  expect(await guardadas(page)).toEqual([]);

  // Otra pestaña con el cerrojo (aquí, la misma página antes de cargar): esta no crea otra.
  await page.addInitScript(() => {
    void navigator.locks.request("mae-web-clave-auto", () => new Promise(() => undefined));
  });
  await abrir(page, "?auto&sin-vincular");
  await expect(boton(page, "Create my key")).toBeEnabled();
  expect(await guardadas(page)).toEqual([]);
  expect(d.vinculadas.size).toBe(1);
});

test("esperando el acceso: otra vez cada diez segundos, hasta el tope; «Check again» vuelve a empezar", async ({
  page,
}) => {
  await page.clock.install();
  await demonioFalso(page);
  await abrir(page);
  await crear(page);
  expect(await contador(page, "__reconexiones")).toBe(1);
  await page.clock.runFor(ESPERA_ACCESO_MS - 500);
  expect(await contador(page, "__reconexiones")).toBe(1);
  await page.clock.runFor(1_000);
  expect(await contador(page, "__reconexiones")).toBe(2);
  // Hasta el tope, y se dice que se dejó de mirar.
  await page.clock.runFor(ESPERA_ACCESO_MS * (INTENTOS_ACCESO + 5));
  expect(await contador(page, "__reconexiones")).toBe(INTENTOS_ACCESO + 1);
  await expect(page.getByRole("status")).toHaveText(P.waitingStopped());
  // «Check again»: en seguida, y vuelve a contar.
  await boton(page, "Check again").click();
  expect(await contador(page, "__reconexiones")).toBe(INTENTOS_ACCESO + 2);
  await page.clock.runFor(ESPERA_ACCESO_MS + 500);
  expect(await contador(page, "__reconexiones")).toBe(INTENTOS_ACCESO + 3);
  // El acceso llega: se vuelve, y ya no se reintenta.
  await acceso(page, "dentro");
  expect(await contador(page, "__volvio")).toBe(1);
  await page.clock.runFor(ESPERA_ACCESO_MS * 3);
  expect(await contador(page, "__reconexiones")).toBe(INTENTOS_ACCESO + 3);
});

test("esperando el acceso, si conectar otra vez cerraría una página abierta en otra pestaña, se dice (#73)", async ({
  page,
}) => {
  await demonioFalso(page);
  await abrir(page);
  await crear(page);
  await boton(page, "Check again").click();
  await expect(page.getByRole("status")).toHaveText(P.checking);
  // Lo que contesta el SharedWorker: no tocaba (aún conectando), nada cambia; algo abierto, se dice.
  await page.evaluate(() => {
    (globalThis as unknown as { __reconexion: (r: string) => void }).__reconexion("no");
  });
  await expect(page.getByRole("status")).toHaveText(P.checking);
  await page.evaluate(() => {
    (globalThis as unknown as { __reconexion: (r: string) => void }).__reconexion("algo-abierto");
  });
  await expect(page.getByRole("status")).toHaveText(P.otherTabOpen);
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando");
});

test("esperando el acceso, la clave revocada (#73): se dice y se mira en seguida si hay otra; sin ninguna vinculada, se deja de esperar y se ofrece crear otra", async ({
  page,
}) => {
  await page.clock.install();
  await demonioFalso(page);
  await abrir(page);
  await crear(page);
  const antes = await contador(page, "__reconexiones");
  // La sesión terminó con la clave revocada (4410): en seguida, sin esperar al reloj.
  await acceso(page, "sustituida");
  await expect(page.getByRole("status")).toHaveText(P.keyReplacedChecking);
  expect(await contador(page, "__reconexiones")).toBe(antes + 1);
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando");
  // Y la siguiente dice que la cuenta no tiene ninguna: ya no se espera.
  await acceso(page, "sin-vincular");
  await expect(page.getByRole("status")).toHaveText(P.keyNoLongerBound);
  await expect(page.locator("#clave")).not.toHaveAttribute("data-fase", "esperando");
  await expect(boton(page, "Create my key")).toBeVisible();
  // El reloj se paró: ni un intento más.
  await page.clock.runFor(ESPERA_ACCESO_MS * 5);
  expect(await contador(page, "__reconexiones")).toBe(antes + 1);
});

test("con la espera y el buzón del servidor: mira durante esos minutos, lo dice, y después dice a quién escribir", async ({
  page,
}) => {
  await page.clock.install();
  await demonioFalso(page);
  await abrir(page, "?sin-vincular&espera=2&contacto=acceso%40empresa.example");
  await crear(page);
  await expect(page.locator("#clave-esperando-texto")).toHaveText(P.waiting("kb-pruebas", 2));
  // Dos minutos, cada diez segundos: 12 veces más, y no una menos ni una más.
  await page.clock.runFor(ESPERA_ACCESO_MS * 12 - 500);
  expect(await contador(page, "__reconexiones")).toBe(12);
  await expect(page.getByRole("status")).not.toHaveText(
    P.waitingStopped(2, "acceso@empresa.example"),
  );
  await page.clock.runFor(ESPERA_ACCESO_MS * 5);
  expect(await contador(page, "__reconexiones")).toBe(13);
  await expect(page.getByRole("status")).toHaveText(P.waitingStopped(2, "acceso@empresa.example"));
});

test("una espera más larga que llega cuando ya se dejó de mirar: se sigue mirando", async ({
  page,
}) => {
  await page.clock.install();
  await demonioFalso(page);
  await abrir(page);
  await crear(page);
  await page.clock.runFor(ESPERA_ACCESO_MS * (INTENTOS_ACCESO + 5));
  expect(await contador(page, "__reconexiones")).toBe(INTENTOS_ACCESO + 1);
  await page.evaluate(() => {
    (globalThis as unknown as { __alta: (a: { esperaMin: number }) => void }).__alta({
      esperaMin: 10,
    });
  });
  await page.clock.runFor(ESPERA_ACCESO_MS + 500);
  expect(await contador(page, "__reconexiones")).toBe(INTENTOS_ACCESO + 2);
});

test("la vinculación que falla con certeza no deja la clave en el dispositivo; la que pudo hacerse, sí", async ({
  page,
}) => {
  const d = await demonioFalso(page);
  // Ya hay otra clave vinculada a la cuenta: el demonio dice que no (409).
  d.vinculadas.set(`${SESION.iss} ${SESION.sub}`, "SHA256:otra");
  await abrir(page);
  await boton(page, "Create my key").click();
  await expect(page.getByRole("alert")).toContainText(
    "Tu cuenta ya está vinculada a otra clave: la tiene que desvincular un administrador antes. (409 binding_conflict)",
  );
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  await expect.poll(() => guardadas(page)).toEqual([]);
  expect(await contador(page, "__reconexiones")).toBe(0);
  await expect(boton(page, "Create my key")).toBeEnabled();

  // El demonio recibe la prueba y falla sin decir que no (un 5xx): pudo vincularse, la clave se
  // queda, y se pide a la sesión que lo intente (si se vinculó, entra).
  await page.unroute("**/__falso/identity/bind");
  await page.route("**/__falso/identity/bind", (r) =>
    r.fulfill({ status: 504, json: { kind: "upstream_timeout" } }),
  );
  await boton(page, "Create my key").click();
  await expect.poll(async () => (await guardadas(page)).length).toBe(1);
  await expect(page.getByRole("alert")).not.toHaveText("");
  expect(await contador(page, "__reconexiones")).toBe(1);
});

test("la copia es opcional y se hace después: el suelo y la confirmación de la frase, el sobre v1 sin la frase, los campos vacíos", async ({
  page,
}, info) => {
  await espiarAlmacenes(page);
  await demonioFalso(page);
  await abrir(page);
  const huella = await crear(page);
  await acceso(page, "dentro");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "lista");
  await expect(page.locator("#clave-huella")).toHaveText(huella);
  await expect(page.locator("#clave-copia")).toBeVisible();
  // Lo que dice la oferta: sin copia, otra clave en un clic y un administrador desvincula la vieja.
  await expect(page.locator("#clave-copia")).toContainText("you create a new key in one click");
  await expect(page.locator("#clave-copia")).toContainText("an administrator unbinds the old one");

  const alerta = page.getByRole("alert");
  let descargas = 0;
  page.on("download", () => descargas++);
  const frase = page.getByLabel("Backup passphrase");
  const otra = page.getByLabel("Repeat the passphrase");
  await frase.fill("x".repeat(11));
  await otra.fill("x".repeat(11));
  await boton(page, "Download the backup").click();
  await expect(alerta).toContainText("al menos 12 caracteres");
  await expect(frase).toHaveValue("");
  await expect(otra).toHaveValue("");
  await frase.fill(FRASE);
  await otra.fill(`${FRASE}!`);
  await boton(page, "Download the backup").click();
  await expect(alerta).toContainText("no coinciden");
  expect(descargas).toBe(0);

  await frase.fill(FRASE);
  await otra.fill(FRASE);
  const descarga = page.waitForEvent("download");
  await boton(page, "Download the backup").click();
  const fichero = info.outputPath("copia.json");
  await (await descarga).saveAs(fichero);
  expect((await descarga).suggestedFilename()).toBe("clave-mae-mae-web.json");
  await expect(page.getByRole("status")).toHaveText(P.downloaded("clave-mae-mae-web.json"));
  const texto = readFileSync(fichero, "utf8");
  const sobre = JSON.parse(texto) as Record<string, unknown>;
  expect([sobre["v"], sobre["kdf"], sobre["fingerprint"]]).toEqual([1, "argon2id", huella]);
  expect(texto.includes(FRASE)).toBe(false);
  await expect(frase).toHaveValue("");
  await expect(otra).toHaveValue("");
  // El enlace de la copia sigue ahí después de descargarla; al salir de la página, revocado.
  const revocados = () =>
    page.evaluate(() => (globalThis as unknown as { __revocados: string[] }).__revocados);
  expect(await revocados()).toEqual([]);
  expect(
    await page.evaluate(() => (globalThis as unknown as { __tocados: string[] }).__tocados),
  ).toEqual([]);
  await page.evaluate(() =>
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
  );
  expect(await revocados()).toHaveLength(1);
});

test("el enlace de la copia se revoca pasado VIDA_ENLACE_COPIA_MS, no antes", async ({ page }) => {
  await espiarAlmacenes(page);
  await page.clock.install();
  await demonioFalso(page);
  await abrir(page);
  await crear(page);
  await acceso(page, "dentro");
  await page.getByLabel("Backup passphrase").fill(FRASE);
  await page.getByLabel("Repeat the passphrase").fill(FRASE);
  const descarga = page.waitForEvent("download");
  await boton(page, "Download the backup").click();
  await descarga;
  const revocados = () =>
    page.evaluate(() => (globalThis as unknown as { __revocados: string[] }).__revocados);
  await page.clock.runFor(VIDA_ENLACE_COPIA_MS - 1_000);
  expect(await revocados()).toEqual([]);
  await page.clock.runFor(2_000);
  expect(await revocados()).toHaveLength(1);
});

test("olvidar la clave de este navegador: un aviso que hay que confirmar; cancelar no borra nada; sí, la borra", async ({
  page,
}) => {
  await demonioFalso(page);
  await abrir(page);
  const huella = await crear(page);
  await acceso(page, "dentro");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "lista");
  await boton(page, "Forget the key on this browser").click();
  await expect(page.locator("#clave-olvidar-aviso")).toBeVisible();
  await expect(boton(page, "Cancel")).toBeFocused();
  await boton(page, "Cancel").click();
  await expect(page.locator("#clave-olvidar-aviso")).toBeHidden();
  expect(await guardadas(page)).toEqual([huella]);
  await boton(page, "Forget the key on this browser").click();
  await boton(page, "Yes, forget it").click();
  await expect(page.getByRole("status")).toHaveText(P.forgottenHere);
  await expect.poll(() => guardadas(page)).toEqual([]);
  // Vinculada a la cuenta y sin la clave aquí: lo dice (otra clave pide que un administrador
  // desvincule esta), y abrir una copia sigue a mano.
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "en-otro");
  await expect(page.locator("#clave-otra")).toBeVisible();
  await expect(page.locator("#clave-abrir-seccion")).toBeVisible();
});

test("abrir una copia: con otra frase o alterada, no; con la suya, se guarda en este navegador y se pide la sesión otra vez", async ({
  page,
}, info) => {
  await demonioFalso(page);
  await abrir(page);
  const huella = await crear(page);
  await acceso(page, "dentro");
  await page.getByLabel("Backup passphrase").fill(FRASE);
  await page.getByLabel("Repeat the passphrase").fill(FRASE);
  const descarga = page.waitForEvent("download");
  await boton(page, "Download the backup").click();
  const fichero = info.outputPath("copia.json");
  await (await descarga).saveAs(fichero);
  // Otro navegador: la misma cuenta (vinculada a esa huella), sin nada guardado.
  await abrir(page, `?vinculada=${encodeURIComponent(huella)}`);
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "en-otro");
  const alerta = page.getByRole("alert");
  const abrirCopia = async (ruta: string, f: string) => {
    await page.getByLabel("Backup file").setInputFiles(ruta);
    await page.getByLabel("Passphrase", { exact: true }).fill(f);
    await boton(page, "Open the backup").click();
  };
  await abrirCopia(fichero, `${FRASE}?`);
  await expect(alerta).toContainText(KEY_TEXT.en.fraseNoAbre);
  await expect(page.getByLabel("Passphrase", { exact: true })).toHaveValue("");
  const sobre = JSON.parse(readFileSync(fichero, "utf8")) as Record<string, unknown>;
  const ct = Buffer.from(String(sobre["ct"]), "base64");
  ct[3] = (ct[3] ?? 0) ^ 0x40;
  const alterada = info.outputPath("alterada.json");
  writeFileSync(alterada, JSON.stringify({ ...sobre, ct: ct.toString("base64") }));
  await abrirCopia(alterada, FRASE);
  await expect(alerta).toContainText(KEY_TEXT.en.fraseNoAbre);
  expect(await guardadas(page)).toEqual([]);
  await abrirCopia(fichero, FRASE);
  await expect(page.getByRole("status")).toHaveText(P.opened(huella));
  await expect.poll(() => guardadas(page)).toEqual([huella]);
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "lista");
  await expect(page.locator("#clave-huella")).toHaveText(huella);
  expect(await contador(page, "__reconexiones")).toBe(1);
  // Un fichero demasiado grande no se lee como copia.
  const grande = info.outputPath("grande.json");
  writeFileSync(grande, `{"v":1,"x":"${"a".repeat(70 * 1024)}"}`);
  await abrirCopia(grande, FRASE);
  await expect(alerta).toHaveText(P.tooBig);
});

test("sin sesión no se crea (y se dice por qué); si el dispositivo no guarda, ni se vincula", async ({
  page,
}) => {
  const d = await demonioFalso(page);
  await abrir(page, "?sin-vincular&sin-sesion");
  await expect(boton(page, "Create my key")).toBeDisabled();
  await expect(page.locator("#clave-crear-porque")).toHaveText(P.signInToBind);
  await abrir(page, "?sin-vincular&guardar-falla");
  await boton(page, "Create my key").click();
  await expect(page.getByRole("alert")).not.toHaveText("");
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
  expect(d.presentadas).toEqual([]);
  expect(d.vinculadas.size).toBe(0);
});

test("un reto malicioso (otra audiencia) o caducado: no se firma, no se presenta nada, se dice por qué y no queda la clave", async ({
  page,
}) => {
  const d = await demonioFalso(page);
  await abrir(page);
  d.retoDado = { aud: "https://otro-demonio.example" };
  await boton(page, "Create my key").click();
  await expect(page.getByRole("alert")).toContainText("El reto es para otro demonio");
  d.retoDado = {};
  d.vida = -5;
  await boton(page, "Create my key").click();
  await expect(page.getByRole("alert")).toContainText("El reto caducó");
  expect(d.presentadas).toEqual([]);
  await expect.poll(() => guardadas(page)).toEqual([]);
  await expect(boton(page, "Create my key")).toBeEnabled();
});

test("al salir de la página a medio paso (pagehide, también hacia la caché de ida y vuelta) la clave se olvida, lo en curso se cancela y se dice; también si forget y dispose fallan", async ({
  page,
}) => {
  for (const consulta of ["?sin-vincular&reto-colgado", "?sin-vincular&reto-colgado&cripto-rota"]) {
    await abrir(page, consulta);
    await boton(page, "Create my key").click();
    await expect(page.getByRole("status")).toHaveText(P.binding);
    await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await expect(page.getByRole("status")).toHaveText(P.forgotStep(P.forgotOnLeave));
    await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave");
    await expect(boton(page, "Create my key")).toBeEnabled();
    // Cancelada antes de presentar la prueba: no se vinculó, y no queda en el dispositivo.
    await expect.poll(() => guardadas(page)).toEqual([]);
  }
});

test("tras diez minutos sin actividad a medio paso la clave se olvida, y se dice; la actividad lo aplaza, la de un script no", async ({
  page,
}) => {
  await page.clock.install();
  await abrir(page, "?sin-vincular&reto-colgado");
  await boton(page, "Create my key").click();
  await expect(page.getByRole("status")).toHaveText(P.binding);
  await page.clock.runFor(INACTIVIDAD_MS - 60_000);
  await page.keyboard.press("Shift");
  await page.clock.runFor(INACTIVIDAD_MS - 1_000);
  await expect(page.getByRole("status")).toHaveText(P.binding);
  // Lo que despacha un script (isTrusted, falso) no es actividad.
  await page.evaluate(() => {
    dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    dispatchEvent(new PointerEvent("pointerdown"));
  });
  await page.clock.runFor(2_000);
  await expect(page.getByRole("status")).toHaveText(P.forgotStep(P.forgotIdle(10)));
  await expect(boton(page, "Create my key")).toBeEnabled();
});

/** La clave de la cuenta en otro navegador (una huella con la forma de las de MAE). */
const VIEJA = `SHA256:${"V".repeat(43)}`;

/** binding y unbind del demonio de mentira: lo que se pidió, en orden, con los retos y vínculos. */
async function sustitucion(
  page: Page,
  unbind: (huella: string) => { status: number; json: object },
): Promise<string[]> {
  const pedidos: string[] = [];
  await page.route("**/__falso/identity/binding", async (r) => {
    pedidos.push("binding");
    await r.fulfill({
      status: 200,
      json: { fingerprint: VIEJA, bound_at: "2026-12-01T09:00:00Z", bound_by: "self" },
    });
  });
  await page.route("**/__falso/identity/unbind", async (r) => {
    const { fingerprint } = r.request().postDataJSON() as { fingerprint: string };
    pedidos.push(`unbind ${fingerprint}`);
    const a = unbind(fingerprint);
    await r.fulfill(a);
  });
  page.on("request", (q) => {
    if (q.url().endsWith("/__falso/identity/bind")) pedidos.push("bind");
  });
  return pedidos;
}

test("sustituir mi clave: la de la cuenta está en otro navegador; se ofrece, se confirma, se quita la de antes y después se crea y vincula la nueva", async ({
  page,
}) => {
  await demonioFalso(page);
  const pedidos = await sustitucion(page, (h) => ({
    status: 200,
    json: { unbound: h, issuer: SESION.iss, subject: SESION.sub, revoked: true },
  }));
  await abrir(page, `?sustituir&vinculada=${encodeURIComponent(VIEJA)}`);
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "en-otro");
  const seccion = page.locator("#clave-sustituir");
  await expect(seccion).toBeVisible();
  // Nada se quita sin confirmarlo; «Cancel» no quita nada.
  await boton(page, "Replace my key").click();
  await boton(page, "Cancel").click();
  await expect(page.locator("#clave-sustituir-confirmar")).toBeHidden();
  await boton(page, "Replace my key").click();
  await boton(page, "Yes, replace it").click();
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando");
  const [nueva] = await guardadas(page);
  expect(nueva).toBeDefined();
  expect(nueva).not.toBe(VIEJA);
  // Primero se quita la de antes; la nueva se vincula después, nunca antes.
  expect(pedidos).toEqual(["binding", `unbind ${VIEJA}`, "bind"]);
});

test("sustituir mi clave con una entrada vieja: MAE pide confirmar (reauthentication_required); no se crea nada y se ofrece «Confirm it's you»", async ({
  page,
}) => {
  await demonioFalso(page);
  const pedidos = await sustitucion(page, () => ({
    status: 403,
    json: {
      error: "insufficient_user_authentication",
      kind: "reauthentication_required",
      max_age: 120,
    },
  }));
  await abrir(page, `?sustituir&vinculada=${encodeURIComponent(VIEJA)}`);
  await boton(page, "Replace my key").click();
  await boton(page, "Yes, replace it").click();
  const error = page.locator("#clave-error");
  await expect(error).toContainText(P.confirmFirst);
  const enlace = page.getByRole("link", { name: P.confirmIdentity });
  await expect(enlace).toHaveAttribute(
    "href",
    `/_/entrar?confirmar=1&a=${encodeURIComponent("/pruebas/navegador/pagina-clave.html")}`,
  );
  expect(await guardadas(page)).toEqual([]);
  expect(pedidos).toEqual(["binding", `unbind ${VIEJA}`]);
});
