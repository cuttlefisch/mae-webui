// SPDX-License-Identifier: GPL-3.0-or-later
// desarrollo/identidades.ts, en un directorio temporal: qué genera, con qué permisos, y que repetir
// no cambia nada. Los temporales (con claves, aunque desechables) van en .cache/pruebas del proyecto,
// nunca en el /tmp compartido: si la prueba se corta antes de borrarlos, se quedan aquí (y en una
// copia de mutantes, se van con ella).
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = new URL("../../desarrollo/identidades.ts", import.meta.url).pathname;
const TEMPORALES = new URL("../../.cache/pruebas/", import.meta.url).pathname;
mkdirSync(TEMPORALES, { recursive: true, mode: 0o700 });
const temporal = () => mkdtempSync(join(TEMPORALES, "identidades-"));
const temporales: string[] = [];
afterEach(() => {
  for (const d of temporales.splice(0)) rmSync(d, { recursive: true, force: true });
});

function generar(dir: string): void {
  // Con plazo: una llamada síncrona colgada pararía el bucle de eventos, y con él el plazo de vitest.
  execFileSync(process.execPath, [script], {
    env: { ...process.env, MAE_WEB_DIR_ENTORNO: dir },
    timeout: 30_000,
  });
}

describe("identidades del entorno de desarrollo", () => {
  it("tres editores, claves 0600 en un directorio 0700, y su lista para el demonio", () => {
    const base = temporal();
    temporales.push(base);
    const dir = join(base, "entorno");
    generar(dir);
    const ids = join(dir, "identidades");
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(ids).mode & 0o777).toBe(0o700);
    const lineas = readFileSync(join(ids, "autorizadas.txt"), "utf8").trim().split("\n");
    expect(lineas.map((l) => l.split(" ")[2])).toEqual(["editor-a", "editor-b", "editor-c"]);
    for (const e of ["editor-a", "editor-b", "editor-c"]) {
      expect(statSync(join(ids, `${e}.key`)).mode & 0o777, e).toBe(0o600);
      expect(readFileSync(join(ids, `${e}.key`), "utf8")).toMatch(new RegExp("^-----BEGIN " + "PRIVATE " + "KEY-----"));
      expect(lineas).toContain(readFileSync(join(ids, `${e}.linea`), "utf8").trim());
    }
  });

  it("un directorio de identidades que ya existía abierto se cierra a 0700", () => {
    const base = temporal();
    temporales.push(base);
    mkdirSync(join(base, "identidades"), { mode: 0o755 });
    chmodSync(join(base, "identidades"), 0o755);
    generar(base);
    expect(statSync(join(base, "identidades")).mode & 0o777).toBe(0o700);
  });

  it("repetir no cambia ninguna clave; una a medias (sin .key) se genera entera", () => {
    const base = temporal();
    temporales.push(base);
    const ids = join(base, "identidades");
    generar(base);
    const antes = readFileSync(join(ids, "autorizadas.txt"), "utf8");
    generar(base);
    expect(readFileSync(join(ids, "autorizadas.txt"), "utf8")).toBe(antes);
    rmSync(join(ids, "editor-b.key"));
    generar(base);
    const despues = readFileSync(join(ids, "autorizadas.txt"), "utf8").split("\n");
    expect(despues[0]).toBe(antes.split("\n")[0]);
    expect(despues[1]).not.toBe(antes.split("\n")[1]);
    expect(despues[1]).toBe(readFileSync(join(ids, "editor-b.linea"), "utf8").trim());
  });

  it("sin cambios, autorizadas.txt no se reescribe (un demonio que la lee no la ve a medias)", () => {
    const base = temporal();
    const ids = join(base, "identidades");
    generar(base);
    const antes = statSync(join(ids, "autorizadas.txt"));
    generar(base);
    const despues = statSync(join(ids, "autorizadas.txt"));
    expect(despues.ino).toBe(antes.ino);
    expect(despues.mtimeMs).toBe(antes.mtimeMs);
    // Y cuando cambia, entra de golpe (otro fichero, renombrado), no reescrita en su sitio.
    rmSync(join(ids, "editor-b.key"));
    generar(base);
    expect(statSync(join(ids, "autorizadas.txt")).ino).not.toBe(antes.ino);
  });

  it("otra generación a la vez se espera; un cerrojo de una cortada (de más de un minuto) se quita", async () => {
    const base = temporal();
    const ids = join(base, "identidades");
    mkdirSync(ids, { recursive: true, mode: 0o700 });
    const cerrojo = join(ids, ".generando");
    // Lo que tarda una generación sin cerrojo, aquí y ahora (con la máquina cargada, más): se espera
    // el triple, para que "aún no generó" diga que esperaba y no que aún no había arrancado.
    const t0 = Date.now();
    generar(temporal());
    const normal = Date.now() - t0;
    // Uno vivo: la generación espera a que se suelte.
    writeFileSync(cerrojo, "");
    const esperando = new Promise<number>((ok) => {
      const hijo = spawn(process.execPath, [script], {
        env: { ...process.env, MAE_WEB_DIR_ENTORNO: base },
        stdio: "ignore",
      });
      hijo.on("exit", (c) => {
        ok(c ?? -1);
      });
    });
    await new Promise((r) => setTimeout(r, 3 * normal));
    expect(existsSync(join(ids, "autorizadas.txt"))).toBe(false);
    rmSync(cerrojo);
    expect(await esperando).toBe(0);
    expect(existsSync(join(ids, "autorizadas.txt"))).toBe(true);
    expect(existsSync(cerrojo)).toBe(false);
    // Uno de hace dos minutos: se quita y se sigue.
    writeFileSync(cerrojo, "");
    const viejo = (Date.now() - 120_000) / 1000;
    utimesSync(cerrojo, viejo, viejo);
    generar(base);
    expect(existsSync(cerrojo)).toBe(false);
  });
});

describe("la clave pública del demonio", () => {
  it("de su línea sale la huella; lo que no es una línea mae-ed25519 de 32 bytes, no", async () => {
    const { huellaDeLinea } = await import("../../desarrollo/entorno.ts");
    const clave = "yks82MBD/oFxhVr0F1Tfr96BbjafjoFmzsxfC+6dvWQ=";
    expect(huellaDeLinea(`mae-ed25519 ${clave} daemon\n`)).toBe(
      "SHA256:" + "HR7WM6PnUs4iyan+vhNS7DrFjgu1dqPxdh859j3JcxI",
    );
    expect(huellaDeLinea(`mae-ed25519 ${clave}`)).toMatch(/^SHA256:/);
    for (const mala of [
      `ssh-ed25519 ${clave} x`,
      "mae-ed25519",
      `mae-ed25519 ${clave.slice(4)}`,
      "",
    ]) {
      expect(() => huellaDeLinea(mala), mala).toThrow(/32 bytes/);
    }
  });
});
