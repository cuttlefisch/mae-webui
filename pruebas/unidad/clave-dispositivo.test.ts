// SPDX-License-Identifier: GPL-3.0-or-later
// La clave guardada en este dispositivo (src/editor/clave-dispositivo.ts; ADR-0017, enmienda del
// 2026-12-04), con el WebCrypto de Node (globalThis.crypto), una semilla de verdad de mae-crypto y un
// IndexedDB en memoria (indexeddb-falso.ts) que deja ver lo que se guarda tal cual:
//
// - lo guardado nunca lleva la semilla en claro (ni sus bytes ni su base64 ni su hex);
// - la clave que la envuelve no se puede exportar (exportKey rechaza), tampoco tras guardarla;
// - un registro de otra huella nunca se abre (ni se intenta descifrar);
// - un cifrado, un IV, una huella (los datos asociados) o una clave de envoltura alterados no abren;
// - borrado el registro, ya no hay clave que abrir.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { instantiate } from "mae-crypto";
import {
  almacenIndexedDB,
  BASE_CLAVES,
  BYTES_IV,
  type ClaveEnvuelta,
  datosAsociados,
  desenvolver,
  envolver,
  esClaveEnvuelta,
  RegistroIlegible,
} from "../../src/editor/clave-dispositivo.ts";
import { indexedDBFalso } from "./indexeddb-falso.ts";

const WASM = readFileSync(new URL("../../vendor/mae-crypto/mae_crypto_wasm.wasm", import.meta.url));

/** Una clave de verdad: su huella y su semilla (exportSeed), de una instancia que se vacía. */
function claveDePrueba(): { huella: string; semilla: Uint8Array } {
  const m = instantiate(WASM);
  const k = m.generate();
  const semilla = Uint8Array.from(Buffer.from(m.exportSeed(k.key), "base64"));
  m.dispose();
  return { huella: k.fingerprint, semilla };
}
const UNA = claveDePrueba();
const OTRA = claveDePrueba();
const CUENTA = "https://idp.example\u0000ana";

/** Si `aguja` aparece seguida dentro de `pajar`. */
function contiene(pajar: Uint8Array, aguja: Uint8Array): boolean {
  outer: for (let i = 0; i + aguja.length <= pajar.length; i++) {
    for (let j = 0; j < aguja.length; j++) if (pajar[i + j] !== aguja[j]) continue outer;
    return true;
  }
  return false;
}

/**
 * Todo lo que se ve de un valor guardado: sus bytes (Uint8Array, ArrayBuffer, vistas) y sus textos,
 * recorriendo objetos y listas. Un CryptoKey no deja ver sus bytes (lo que prueba exportKey).
 */
function partes(v: unknown, bytes: Uint8Array[] = [], textos: string[] = []) {
  if (typeof v === "string") textos.push(v);
  else if (v instanceof ArrayBuffer) bytes.push(new Uint8Array(v));
  else if (ArrayBuffer.isView(v)) bytes.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  else if (typeof v === "object" && v !== null && !(v instanceof CryptoKey)) {
    for (const [k, x] of Object.entries(v)) {
      textos.push(k);
      partes(x, bytes, textos);
    }
  }
  return { bytes, textos };
}

/** Si en `v` está la semilla en claro: sus bytes, su base64 (también sin relleno) o su hex. */
function llevaLaSemilla(v: unknown, semilla: Uint8Array): boolean {
  const { bytes, textos } = partes(v);
  const b64 = Buffer.from(semilla).toString("base64");
  const formas = [
    b64,
    b64.replace(/=+$/, ""),
    Buffer.from(semilla).toString("base64url"),
    Buffer.from(semilla).toString("hex"),
  ];
  return (
    bytes.some((b) => contiene(b, semilla)) ||
    textos.some((t) => formas.some((f) => t.includes(f) || t.toLowerCase().includes(f)))
  );
}

async function guardadaEnIndexedDB(c: { huella: string; semilla: Uint8Array }) {
  const falso = indexedDBFalso();
  const almacen = almacenIndexedDB(falso.idb);
  await almacen.guardar({ ...(await envolver(c.huella, c.semilla)), cuenta: CUENTA });
  const crudo = falso.tablas.get(BASE_CLAVES)?.get("claves")?.get(c.huella);
  return { falso, almacen, crudo };
}

describe("la clave de este dispositivo: lo que se guarda", () => {
  it("lo guardado en IndexedDB nunca lleva la semilla en claro, y solo lleva sus campos", async () => {
    const { crudo, almacen } = await guardadaEnIndexedDB(UNA);
    expect(crudo).toBeDefined();
    // La comprobación ve la semilla cuando está (si no, no probaría nada).
    expect(llevaLaSemilla({ x: [new Uint8Array([9, ...UNA.semilla, 9])] }, UNA.semilla)).toBe(true);
    expect(llevaLaSemilla({ x: Buffer.from(UNA.semilla).toString("base64") }, UNA.semilla)).toBe(
      true,
    );
    expect(llevaLaSemilla(crudo, UNA.semilla)).toBe(false);
    expect(Object.keys(crudo as object).sort()).toEqual(
      ["cifrado", "cuenta", "envoltura", "huella", "iv", "v"].sort(),
    );
    // Y lo que se lee de vuelta, tampoco.
    expect(llevaLaSemilla(await almacen.leer(UNA.huella), UNA.semilla)).toBe(false);
  });

  it("envolver no toca la semilla de quien llama (la pone a cero él) y no la guarda en ninguna parte", async () => {
    const semilla = new Uint8Array(UNA.semilla);
    const c = await envolver(UNA.huella, semilla);
    expect(semilla).toEqual(UNA.semilla);
    semilla.fill(0);
    // Lo envuelto no dependía de la vista de quien llama: sigue abriendo la semilla de verdad.
    expect(await desenvolver(c, UNA.huella)).toEqual(UNA.semilla);
  });

  it("la clave que la envuelve no se puede exportar: exportKey rechaza, antes y después de guardarla", async () => {
    const { crudo, almacen } = await guardadaEnIndexedDB(UNA);
    const leido = await almacen.leer(UNA.huella);
    for (const k of [(crudo as ClaveEnvuelta).envoltura, leido?.envoltura]) {
      expect(k).toBeInstanceOf(CryptoKey);
      expect(k?.extractable).toBe(false);
      expect(k?.algorithm).toMatchObject({ name: "AES-GCM", length: 256 });
      expect([...(k?.usages ?? [])].sort()).toEqual(["decrypt", "encrypt"]);
      for (const formato of ["raw", "jwk"] as const)
        await expect(crypto.subtle.exportKey(formato, k as CryptoKey)).rejects.toThrow();
      // Ni para envolverla con otra.
      const otra = await crypto.subtle.generateKey({ name: "AES-KW", length: 256 }, false, [
        "wrapKey",
      ]);
      await expect(
        crypto.subtle.wrapKey("raw", k as CryptoKey, otra, { name: "AES-KW" }),
      ).rejects.toThrow();
    }
  });

  it("cada vez, una clave de envoltura y un IV de 96 bits nuevos", async () => {
    const a = await envolver(UNA.huella, UNA.semilla);
    const b = await envolver(UNA.huella, UNA.semilla);
    expect(a.iv.length).toBe(BYTES_IV);
    expect(a.iv).not.toEqual(b.iv);
    expect(a.cifrado).not.toEqual(b.cifrado);
    expect(a.envoltura).not.toBe(b.envoltura);
    // La envoltura de una no abre la otra.
    await expect(desenvolver({ ...a, envoltura: b.envoltura }, UNA.huella)).rejects.toThrow(
      RegistroIlegible,
    );
  });

  it("la huella va en los datos asociados: con el dominio, y distinta para cada huella", () => {
    const a = new TextDecoder().decode(datosAsociados(UNA.huella));
    expect(a).toBe(`mae-web/clave-dispositivo/v1\u0000${UNA.huella}`);
    expect(datosAsociados(OTRA.huella)).not.toEqual(datosAsociados(UNA.huella));
  });
});

describe("la clave de este dispositivo: lo que se abre", () => {
  it("abre la semilla de su huella", async () => {
    const c = await envolver(UNA.huella, UNA.semilla);
    expect(await desenvolver(c, UNA.huella)).toEqual(UNA.semilla);
  });

  it("un registro de otra huella nunca se abre: ni se intenta descifrar", async () => {
    const c = await envolver(UNA.huella, UNA.semilla);
    const sutil = crypto.subtle;
    const descifrar = vi.spyOn(sutil, "decrypt");
    try {
      await expect(desenvolver(c, OTRA.huella, sutil)).rejects.toThrow(RegistroIlegible);
      expect(descifrar).not.toHaveBeenCalled();
    } finally {
      descifrar.mockRestore();
    }
    // Con la huella del registro cambiada a la pedida (un registro de UNA puesto como de OTRA): los
    // datos asociados no casan, y AES-GCM lo rechaza.
    await expect(desenvolver({ ...c, huella: OTRA.huella }, OTRA.huella)).rejects.toThrow(
      RegistroIlegible,
    );
  });

  it("en IndexedDB: leer una huella da solo su registro; uno guardado bajo otra huella no se da", async () => {
    const { falso, almacen } = await guardadaEnIndexedDB(UNA);
    expect(await almacen.leer(OTRA.huella)).toBeUndefined();
    // Alguien pone el registro de UNA bajo la clave de OTRA (el campo huella sigue diciendo UNA).
    const tabla = falso.tablas.get(BASE_CLAVES)?.get("claves");
    tabla?.set(OTRA.huella, tabla.get(UNA.huella));
    expect(await almacen.leer(OTRA.huella)).toBeUndefined();
  });

  it("alterado, falla cerrado: el cifrado, el IV, la huella de los datos asociados o la envoltura", async () => {
    const c = await envolver(UNA.huella, UNA.semilla);
    const voltear = (b: Uint8Array, i: number) => {
      const x = new Uint8Array(b);
      x[i] = (x[i] ?? 0) ^ 1;
      return x;
    };
    const alterados: ClaveEnvuelta[] = [
      { ...c, cifrado: voltear(c.cifrado, 0) },
      { ...c, cifrado: voltear(c.cifrado, c.cifrado.length - 1) },
      { ...c, iv: voltear(c.iv, 5) },
      { ...c, envoltura: (await envolver(UNA.huella, UNA.semilla)).envoltura },
    ];
    for (const a of alterados)
      await expect(desenvolver(a, UNA.huella)).rejects.toThrow(RegistroIlegible);
    // Los datos asociados: cifrado con los de otra huella (el mismo IV y la misma clave), no abre con
    // los de UNA.
    const conOtros = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv: new Uint8Array(c.iv),
          additionalData: datosAsociados(OTRA.huella),
          tagLength: 128,
        },
        c.envoltura,
        new Uint8Array(UNA.semilla),
      ),
    );
    await expect(desenvolver({ ...c, cifrado: conOtros }, UNA.huella)).rejects.toThrow(
      RegistroIlegible,
    );
    // El error no dice nada de WebCrypto ni de la semilla.
    const e = await desenvolver(alterados[0] as ClaveEnvuelta, UNA.huella).catch((x: unknown) => x);
    expect(String(e)).not.toMatch(/OperationError|semilla:/u);
  });

  it("lo que no tiene la forma no se acepta: una clave extraíble, otro tamaño, otra versión, otra huella", async () => {
    const c = await envolver(UNA.huella, UNA.semilla);
    expect(esClaveEnvuelta(c)).toBe(true);
    const extraible = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, [
      "encrypt",
      "decrypt",
    ]);
    const corta = await crypto.subtle.generateKey({ name: "AES-GCM", length: 128 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const malos: unknown[] = [
      { ...c, envoltura: extraible },
      { ...c, envoltura: corta },
      { ...c, iv: new Uint8Array(16) },
      { ...c, cifrado: new Uint8Array(32) },
      { ...c, v: 2 },
      { ...c, huella: "SHA256:corta" },
      { ...c, envoltura: "no es una clave" },
      null,
    ];
    for (const m of malos) {
      expect(esClaveEnvuelta(m)).toBe(false);
      await expect(desenvolver(m as ClaveEnvuelta, UNA.huella)).rejects.toThrow(RegistroIlegible);
    }
    // En IndexedDB, uno así se lee como si no estuviera.
    const falso = indexedDBFalso();
    const almacen = almacenIndexedDB(falso.idb);
    await almacen.guardar({ ...c, cuenta: CUENTA });
    const tabla = falso.tablas.get(BASE_CLAVES)?.get("claves");
    tabla?.set(UNA.huella, { ...c, cuenta: CUENTA, envoltura: extraible });
    expect(await almacen.leer(UNA.huella)).toBeUndefined();
    expect(await almacen.deLaCuenta(CUENTA)).toEqual([]);
  });

  it("borrado el registro, ya no hay clave que abrir; las de cada cuenta, por separado", async () => {
    const falso = indexedDBFalso();
    const almacen = almacenIndexedDB(falso.idb);
    await almacen.guardar({ ...(await envolver(UNA.huella, UNA.semilla)), cuenta: CUENTA });
    await almacen.guardar({
      ...(await envolver(OTRA.huella, OTRA.semilla)),
      cuenta: "https://idp.example\u0000carla",
    });
    expect(await almacen.deLaCuenta(CUENTA)).toEqual([UNA.huella]);
    await almacen.borrar(UNA.huella);
    expect(await almacen.leer(UNA.huella)).toBeUndefined();
    expect(await almacen.deLaCuenta(CUENTA)).toEqual([]);
    expect(await almacen.leer(OTRA.huella)).toBeDefined();
  });
});
