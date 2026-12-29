// SPDX-License-Identifier: GPL-3.0-or-later
// desarrollo/identidades.ts, en un directorio temporal: qué genera, con qué permisos, y que repetir
// no cambia nada. Los temporales (con claves, aunque desechables) van en .cache/pruebas del proyecto,
// nunca en el /tmp compartido: si la prueba se corta antes de borrarlos, se quedan aquí (y en una
// copia de mutantes, se van con ella).
import { execFileSync } from "node:child_process";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generarIdentidades } from "../../desarrollo/identidades.ts";

const script = new URL("../../desarrollo/identidades.ts", import.meta.url).pathname;
const TEMPORALES = new URL("../../.cache/pruebas/", import.meta.url).pathname;
mkdirSync(TEMPORALES, { recursive: true, mode: 0o700 });
const temporal = () => mkdtempSync(join(TEMPORALES, "identidades-"));
const temporales: string[] = [];
afterEach(() => {
  for (const d of temporales.splice(0)) rmSync(d, { recursive: true, force: true });
});

/**
 * En el mismo proceso: lanzar Node en cada llamada (hasta tres por prueba) hacía que, con la máquina
 * cargada, una prueba pasara del plazo de vitest sin que nada fallara de verdad. El guion se prueba
 * una vez aparte (abajo).
 */
function generar(dir: string): string[] {
  return generarIdentidades({
    entorno: dir,
    identidades: join(dir, "identidades"),
    publico: join(dir, "publico"),
    tls: join(dir, "tls-ws"),
    cerrarEntorno: true,
  });
}

describe("identidades del entorno de desarrollo", () => {
  it("el guion las genera como la función, en .cache/entorno salvo que se diga otro", () => {
    const base = temporal();
    temporales.push(base);
    const dir = join(base, "entorno");
    // El único que lanza otro proceso: comprueba que el guion llama a la función.
    execFileSync(process.execPath, [script], {
      env: { ...process.env, MAE_WEB_DIR_ENTORNO: dir },
      timeout: 60_000,
    });
    const lineas = readFileSync(join(dir, "identidades", "autorizadas.txt"), "utf8")
      .trim()
      .split("\n");
    expect(lineas).toHaveLength(4);
    // Con un directorio que se pasa de fuera, el guion no cambia sus permisos (solo el suyo).
    expect(statSync(join(dir, "identidades")).mode & 0o777).toBe(0o700);
  }, 90_000);

  it("un directorio del entorno que se pasa de fuera no cambia de permisos", () => {
    const base = temporal();
    temporales.push(base);
    const dir = join(base, "fuera");
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    generarIdentidades({
      entorno: dir,
      identidades: join(dir, "identidades"),
      publico: join(dir, "publico"),
      tls: join(dir, "tls-ws"),
      cerrarEntorno: false,
    });
    expect(statSync(dir).mode & 0o777).toBe(0o755);
    expect(statSync(join(dir, "identidades")).mode & 0o777).toBe(0o700);
  });

  it("tres editores y el lector, claves 0600 en un directorio 0700, y su lista para el demonio", () => {
    const base = temporal();
    temporales.push(base);
    const dir = join(base, "entorno");
    generar(dir);
    const ids = join(dir, "identidades");
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(ids).mode & 0o777).toBe(0o700);
    const lineas = readFileSync(join(ids, "autorizadas.txt"), "utf8").trim().split("\n");
    expect(lineas.map((l) => l.split(" ")[2])).toEqual([
      "editor-a",
      "editor-b",
      "editor-c",
      "lector",
    ]);
    for (const e of ["editor-a", "editor-b", "editor-c", "lector"]) {
      expect(statSync(join(ids, `${e}.key`)).mode & 0o777, e).toBe(0o600);
      expect(readFileSync(join(ids, `${e}.key`), "utf8")).toMatch(
        new RegExp("^-----BEGIN " + "PRIVATE " + "KEY-----"),
      );
      expect(lineas).toContain(readFileSync(join(ids, `${e}.linea`), "utf8").trim());
    }
  });

  it("un entorno que ya tenía los editores recibe el lector, sin tocar las claves que había", () => {
    const base = temporal();
    temporales.push(base);
    const ids = join(base, "identidades");
    generar(base);
    const claveA = readFileSync(join(ids, "editor-a.key"), "utf8");
    // Como un entorno de antes del lector.
    for (const f of ["lector.key", "lector.crt", "lector.huella", "lector.linea"])
      rmSync(join(ids, f));
    generar(base);
    expect(readFileSync(join(ids, "editor-a.key"), "utf8")).toBe(claveA);
    const lineas = readFileSync(join(ids, "autorizadas.txt"), "utf8").trim().split("\n");
    expect(lineas.map((l) => l.split(" ")[2])).toEqual([
      "editor-a",
      "editor-b",
      "editor-c",
      "lector",
    ]);
  });

  it("un directorio del entorno que ya existía abierto se cierra a 0700", () => {
    const base = temporal();
    temporales.push(base);
    const dir = join(base, "entorno");
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    generar(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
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
});

describe("el certificado del escucha WebSocket del demonio", () => {
  it("en tls-ws/ (0700), la clave 0600; repetir no lo cambia y uno a medias se genera entero", () => {
    const base = temporal();
    temporales.push(base);
    const tls = join(base, "tls-ws");
    mkdirSync(tls, { mode: 0o755 });
    chmodSync(tls, 0o755);
    expect(generar(base)).toContain("certificado del escucha WebSocket");
    expect(statSync(tls).mode & 0o777).toBe(0o700);
    expect(statSync(join(tls, "ws.key")).mode & 0o777).toBe(0o600);
    const cert = readFileSync(join(tls, "ws.crt"), "utf8");
    const clave = readFileSync(join(tls, "ws.key"), "utf8");
    expect(new X509Certificate(cert).checkPrivateKey(createPrivateKey(clave))).toBe(true);
    expect(generar(base)).toEqual([]);
    expect(readFileSync(join(tls, "ws.crt"), "utf8")).toBe(cert);
    rmSync(join(tls, "ws.key"));
    expect(generar(base)).toEqual(["certificado del escucha WebSocket"]);
    const otro = new X509Certificate(readFileSync(join(tls, "ws.crt"), "utf8"));
    expect(otro.raw.equals(new X509Certificate(cert).raw)).toBe(false);
    expect(otro.checkPrivateKey(createPrivateKey(readFileSync(join(tls, "ws.key"), "utf8")))).toBe(
      true,
    );
  });
});

describe("las claves que ya había, abiertas", () => {
  it("se cierran a 0600 en cada ejecución: la del certificado y las de las identidades", () => {
    const base = temporal();
    temporales.push(base);
    generar(base);
    const claves = [
      join(base, "tls-ws", "ws.key"),
      join(base, "identidades", "editor-a.key"),
      join(base, "identidades", "lector.key"),
    ];
    const antes = claves.map((c) => readFileSync(c, "utf8"));
    for (const c of claves) chmodSync(c, 0o644);
    expect(generar(base)).toEqual([]);
    for (const c of claves) expect(statSync(c).mode & 0o777, c).toBe(0o600);
    // Las mismas claves: se cierran, no se cambian.
    expect(claves.map((c) => readFileSync(c, "utf8"))).toEqual(antes);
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
