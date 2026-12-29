// SPDX-License-Identifier: GPL-3.0-or-later
// La clave de miembro en la página de la clave (src/editor/clave.ts; ADR-0017), con el WASM de
// mae-crypto de verdad: la huella y la forma pública; que el reto se firma con la audiencia, el emisor
// y el sujeto de la sesión (sin audiencia, no se vincula), diga lo que diga el reto; el suelo de la frase,
// el de mae-crypto; que olvidar borra la clave y pone a cero la memoria de su instancia; que nada se
// escribe en ningún almacén del navegador; y que los errores no llevan secretos. Y la carga del WASM
// (src/mae-crypto/cargar.ts), con su huella. Y guardarla en el dispositivo (ADR-0017, enmienda del
// 2026-12-04): al SharedWorker solo va la clave envuelta, y se vuelve a abrir solo bajo su huella.
//
// Y las salidas: olvidar no espera a lo que está en curso (lo cancela), y la clave se olvida sola al
// salir de la página (pagehide, también hacia la caché de ida y vuelta; freeze) y tras INACTIVIDAD_MS
// sin actividad; una instancia que no se queda la clave se retira.
//
// Las claves de estas pruebas salen de una entropía fija (la opción de prueba del cargador,
// pruebas/comun/entropia-de-prueba.ts): solo aquí, nunca en lo que se construye
// (construccion-clave.test.ts).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { instantiate, MaeCryptoError } from "mae-crypto";
import {
  caracteres,
  ClaveEnMemoria,
  type Cripto,
  FalloDeClave,
  formaPublica,
  INACTIVIDAD_MS,
  mensajeDeError,
  MINIMO_FRASE,
  type Olvido,
  problemaDeFrase,
  SI_SE_VINCULO,
  vigilarSalidas,
  type Vinculador,
} from "../../src/editor/clave.ts";
import {
  ErrorDelDemonio,
  leerReto,
  leerVinculacion,
  type RetoDeLaSesion,
  SinRespuesta,
} from "../../src/editor/sesion.ts";
import { avisoDeOlvido, VIDA_ENLACE_COPIA_MS } from "../../src/editor/clave-vista.ts";
import {
  type ClaveEnvuelta,
  esClaveEnvuelta,
  RegistroIlegible,
} from "../../src/editor/clave-dispositivo.ts";
import { cargarMaeCrypto, HuellaIncorrecta } from "../../src/mae-crypto/cargar.ts";
import { KEY_TEXT } from "../../src/editor/textos-clave.ts";
import { WASM_SHA256 } from "../../src/mae-crypto/huella.ts";
import { huellaDeLinea } from "../../desarrollo/entorno.ts";
import { entropiaFija } from "../comun/entropia-de-prueba.ts";
import { espiarAlmacenes } from "../comun/espia-almacenes.ts";
import { DemonioDeVinculacion, firmaValida, textoDeReto } from "../comun/vinculacion-falsa.ts";

const WASM = readFileSync(new URL("../../vendor/mae-crypto/mae_crypto_wasm.wasm", import.meta.url));
const fijado = readFileSync(new URL("../../vendor/mae-crypto/fijado.env", import.meta.url), "utf8");

const ISS = "https://idp.example/application/o/mae-web/";
const SUB = "sujeto-de-la-sesion";
const AUD = "https://mae.example:9475";
// Secretos sintéticos de las pruebas: se buscan en lo que se enseña, nunca se imprimen.
const FRASE = "frase-de-prueba-que-no-sale";
const TOKEN = "token-de-prueba-que-no-sale";

/**
 * El plazo de las pruebas que sellan o abren copias. Cada sello o apertura es una derivación argon2id
 * con el coste de producción (el de mae-crypto: la página no lo baja, y estas pruebas tampoco), de
 * medio segundo con la máquina libre; «abrir una copia» hace seis. Con la suite entera en todos los
 * núcleos, cada una tarda varias veces eso, y los 5 s por omisión de Vitest no dan (falló así a 6 s).
 */
const PLAZO_KDF = 30_000;

interface Llamada {
  op: string;
  args: unknown[];
}

/** Una instancia de verdad, con sus llamadas apuntadas, y su memoria a la vista. */
function criptoDePrueba(inicio = 0x21) {
  const e = entropiaFija(inicio);
  const m = instantiate(WASM, e.opciones);
  const llamadas: Llamada[] = [];
  const espia = new Proxy(m, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r) as unknown;
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        llamadas.push({ op: String(k), args });
        return (v as (...a: unknown[]) => unknown).apply(t, args);
      };
    },
  });
  const memoria = () =>
    new Uint8Array(
      (m as unknown as { exports: { memory: WebAssembly.Memory } }).exports.memory.buffer,
    );
  const contiene = (b: Uint8Array) => Buffer.from(memoria()).indexOf(Buffer.from(b)) >= 0;
  return { m, espia, llamadas, memoria, contiene, semilla: e.semilla };
}

type Prueba = ReturnType<typeof criptoDePrueba>;

/** Una ClaveEnMemoria cuyas instancias se apuntan. */
function claveDePrueba() {
  const instancias: Prueba[] = [];
  const clave = new ClaveEnMemoria(() => {
    const c = criptoDePrueba(0x21 + instancias.length * 3);
    instancias.push(c);
    return Promise.resolve(c.espia as Cripto);
  });
  return { clave, instancias };
}

/**
 * El vinculador de la página con el demonio de mentira detrás (el SharedWorker y MAE). `sesion`: lo
 * que el SharedWorker dice de su sesión (/_/yo) con el reto.
 */
function vinculadorCon(
  d: DemonioDeVinculacion,
  sesion: { iss: string; sub: string; aud?: string } = { iss: ISS, sub: SUB, aud: AUD },
) {
  const vistos = { retos: 0, presentadas: 0 };
  const v: Vinculador = {
    reto(huella) {
      vistos.retos++;
      const r = leerReto(d.reto(huella));
      return Promise.resolve({
        ...r,
        iss: sesion.iss,
        sub: sesion.sub,
        ...(sesion.aud === undefined ? {} : { aud: sesion.aud }),
      });
    },
    vincular(cuerpo) {
      vistos.presentadas++;
      const r = d.vincular({ ...cuerpo });
      if (r.estado !== 200) {
        const k = r.cuerpo["kind"];
        const f = r.cuerpo["field"];
        return Promise.reject(
          new ErrorDelDemonio(
            "/identity/bind",
            r.estado,
            typeof k === "string" ? k : undefined,
            typeof f === "string" ? f : undefined,
          ),
        );
      }
      return Promise.resolve(leerVinculacion(r.cuerpo));
    },
  };
  return { v, vistos };
}

const fallo = async (p: Promise<unknown>): Promise<unknown> => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("no falló");
};

describe("la clave de la página (clave.ts)", () => {
  it("la huella es SHA256: y la base64 sin relleno de la SHA-256 de la clave pública; la forma pública, «mae-ed25519 <base64> <etiqueta>», de la misma huella", async () => {
    const { clave, instancias } = claveDePrueba();
    const v = await clave.generar("mi-portatil");
    const info = instancias[0]?.llamadas.find((l) => l.op === "generate");
    expect(info).toBeDefined();
    expect(v.huella).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    const [algoritmo, b64, etiqueta, ...resto] = v.publica.split(" ");
    expect([algoritmo, etiqueta, resto]).toEqual(["mae-ed25519", "mi-portatil", []]);
    const crudos = Buffer.from(b64 ?? "", "base64");
    expect(crudos.byteLength).toBe(32);
    expect(Buffer.from(crudos).toString("base64")).toBe(b64);
    expect(v.huella).toBe(
      "SHA256:" + createHash("sha256").update(crudos).digest("base64").replace(/=+$/, ""),
    );
    // La misma que calcula el entorno (y el demonio) de una línea de authorized_keys.
    expect(huellaDeLinea(v.publica)).toBe(v.huella);
    expect(() => formaPublica(b64 ?? "", "con espacio")).toThrow();
    expect(() => formaPublica("corta", "x")).toThrow();
    await expect(clave.generar("otra")).rejects.toThrow(FalloDeClave);
    expect(instancias).toHaveLength(1);
  });

  it("vincula: el reto se firma con la audiencia, el emisor y el sujeto de la sesión; la prueba la acepta el demonio (la firma, sobre el texto exacto)", async () => {
    const { clave, instancias } = claveDePrueba();
    const d = new DemonioDeVinculacion(ISS, SUB, AUD);
    const { v } = vinculadorCon(d);
    const k = await clave.generar("a");
    const hecha = await clave.vincular(v);
    expect(hecha).toEqual({ principal: k.huella, kind: "agent", bound_by: "proof" });
    expect(clave.vista?.vinculada).toEqual(hecha);
    const firmar = instancias[0]?.llamadas.filter((l) => l.op === "signChallenge") ?? [];
    expect(firmar).toHaveLength(1);
    const pedido = firmar[0]?.args[0] as Record<string, unknown>;
    expect([pedido["audience"], pedido["issuer"], pedido["subject"]]).toEqual([AUD, ISS, SUB]);
    // Lo presentado: la clave pública y una firma que valida sobre el texto del reto, byte a byte.
    const presentada = d.presentadas[0] ?? {};
    const texto = String(pedido["challenge"]);
    expect(
      firmaValida(String(presentada["public_key"]), texto, String(presentada["signature"])),
    ).toBe(true);
    expect(Object.keys(presentada).sort()).toEqual(["challenge_id", "public_key", "signature"]);
  });

  for (const [que, dado, codigo] of [
    ["otra audiencia", { aud: "https://otro-demonio.example" }, "other-audience"],
    ["otro emisor", { iss: "https://otro-idp.example/" }, "other-issuer"],
    ["otro sujeto", { sub: "otra-persona" }, "other-subject"],
    ["otra clave", { fingerprint: "SHA256:" + "A".repeat(43) }, "other-key"],
  ] as const) {
    it(`un reto malicioso (${que}) no cambia lo que se firma: no se firma, y no se presenta nada`, async () => {
      const { clave, instancias } = claveDePrueba();
      const d = new DemonioDeVinculacion(ISS, SUB, AUD);
      d.retoDado = dado;
      const { v, vistos } = vinculadorCon(d);
      await clave.generar("a");
      const e = await fallo(clave.vincular(v));
      expect(e).toBeInstanceOf(MaeCryptoError);
      expect((e as MaeCryptoError).code).toBe(codigo);
      expect(vistos.presentadas).toBe(0);
      expect(clave.vista?.vinculada).toBeUndefined();
      // Lo que se pidió firmar fue lo de la página, no lo del reto.
      const pedido = instancias[0]?.llamadas.find((l) => l.op === "signChallenge")?.args[0] as
        Record<string, unknown> | undefined;
      expect([pedido?.["audience"], pedido?.["issuer"], pedido?.["subject"]]).toEqual([
        AUD,
        ISS,
        SUB,
      ]);
    });
  }

  it("la sesión es otra que la del reto (el SharedWorker dice otro sujeto): no se firma", async () => {
    const { clave } = claveDePrueba();
    const d = new DemonioDeVinculacion(ISS, SUB, AUD);
    const { v, vistos } = vinculadorCon(d, { iss: ISS, sub: "otra-sesion", aud: AUD });
    await clave.generar("a");
    const e = await fallo(clave.vincular(v));
    expect((e as MaeCryptoError).code).toBe("other-subject");
    expect(vistos.presentadas).toBe(0);
  });

  it("un reto caducado no se firma; la prueba de otro reto (challenge_id) no se presenta; otra huella vinculada, un error", async () => {
    const { clave } = claveDePrueba();
    const d = new DemonioDeVinculacion(ISS, SUB, AUD);
    d.vida = -5;
    const { v, vistos } = vinculadorCon(d);
    await clave.generar("a");
    expect(((await fallo(clave.vincular(v))) as MaeCryptoError).code).toBe("expired");
    d.vida = 300;
    // El SharedWorker dice otro identificador que el del reto: la prueba no es de este reto.
    const cambiado: Vinculador = {
      reto: async (h) => ({ ...(await v.reto(h)), id: "otro-identificador-de-reto" }),
      vincular: (c) => v.vincular(c),
    };
    expect(await fallo(clave.vincular(cambiado))).toBeInstanceOf(FalloDeClave);
    expect(vistos.presentadas).toBe(0);
    // El demonio dice que vinculó otra huella.
    const otra: Vinculador = {
      reto: (h) => v.reto(h),
      vincular: async (c) => ({ ...(await v.vincular(c)), principal: "SHA256:" + "B".repeat(43) }),
    };
    expect(await fallo(clave.vincular(otra))).toBeInstanceOf(FalloDeClave);
    expect(clave.vista?.vinculada).toBeUndefined();
  });

  it("sin audiencia de la sesión (o vacía), no se vincula: no se firma y nada se presenta", async () => {
    const { clave, instancias } = claveDePrueba();
    await clave.generar("a");
    for (const sesion of [
      { iss: ISS, sub: SUB },
      { iss: ISS, sub: SUB, aud: "" },
    ]) {
      const { v, vistos } = vinculadorCon(new DemonioDeVinculacion(ISS, SUB, AUD), sesion);
      expect(await fallo(clave.vincular(v))).toBeInstanceOf(FalloDeClave);
      expect(vistos.retos).toBe(1);
      expect(vistos.presentadas).toBe(0);
    }
    expect(instancias[0]?.llamadas.some((l) => l.op === "signChallenge")).toBe(false);
    expect(clave.vista?.vinculada).toBeUndefined();
  });

  it("la audiencia que se firma es la de la sesión (/_/yo, con el reto), no la del reto: con otra en la sesión, se firma esa y el demonio no la acepta", async () => {
    const buena = claveDePrueba();
    await buena.clave.generar("a");
    const d = new DemonioDeVinculacion(ISS, SUB, AUD);
    expect((await buena.clave.vincular(vinculadorCon(d).v)).principal).toMatch(/^SHA256:/);
    const firmada = buena.instancias[0]?.llamadas.find((l) => l.op === "signChallenge")?.args[0] as
      Record<string, unknown> | undefined;
    expect(firmada?.["audience"]).toBe(AUD);
    // La sesión dice otra audiencia que la del demonio (y la del reto): se firma la de la sesión.
    const mala = claveDePrueba();
    await mala.clave.generar("b");
    const otra = vinculadorCon(new DemonioDeVinculacion(ISS, SUB, AUD), {
      iss: ISS,
      sub: SUB,
      aud: "https://otro.example",
    });
    expect(await fallo(mala.clave.vincular(otra.v))).toBeDefined();
    const pedida = mala.instancias[0]?.llamadas.find((l) => l.op === "signChallenge")?.args[0] as
      Record<string, unknown> | undefined;
    expect(pedida?.["audience"]).toBe("https://otro.example");
    expect(otra.vistos.presentadas).toBe(0);
    expect(mala.clave.vista?.vinculada).toBeUndefined();
  });

  it(
    // El nombre, literal: con el valor del módulo, un mutante de MINIMO_FRASE cambiaría el nombre y la
    // prueba que lo mata no se podría repetir sin mutar.
    "el suelo de la frase es 12 caracteres tras NFC, el mismo que el de mae-crypto: con menos, ni se llama a backupSeal",
    async () => {
      // Lo decidido (ADR-0017): 12. Y es el del módulo: 11 no sella, 12 sí.
      expect(MINIMO_FRASE).toBe(12);
      const m = criptoDePrueba();
      const k = m.m.generate();
      const e11 = await fallo(
        Promise.resolve().then(() => m.m.backupSeal({ key: k.key, passphrase: "x".repeat(11) })),
      );
      expect((e11 as MaeCryptoError).code).toBe("passphrase-weak");
      expect(m.m.backupSeal({ key: k.key, passphrase: "x".repeat(12) })).toContain('"v":1');
      m.m.dispose();

      // Caracteres, no unidades UTF-16 ni bytes: 6 «é» compuestas (12 unidades) son 6; 12 astrales, 12.
      expect(caracteres("é".repeat(6))).toBe(6);
      expect(caracteres("𝄞".repeat(12))).toBe(12);
      expect(problemaDeFrase("x".repeat(11), "x".repeat(11))).toMatch(/al menos 12/);
      expect(problemaDeFrase("é".repeat(6), "é".repeat(6))).toMatch(/al menos 12/);
      expect(problemaDeFrase("𝄞".repeat(12), "𝄞".repeat(12))).toBeUndefined();
      expect(problemaDeFrase("x".repeat(12), "x".repeat(12))).toBeUndefined();

      const { clave, instancias } = claveDePrueba();
      await clave.generar("a");
      for (const [f, otra] of [
        ["x".repeat(11), "x".repeat(11)],
        ["é".repeat(6), "é".repeat(6)],
        [FRASE, FRASE + "!"],
      ] as const) {
        expect(await fallo(clave.guardar(f, otra))).toBeInstanceOf(FalloDeClave);
      }
      expect(instancias[0]?.llamadas.filter((l) => l.op === "backupSeal")).toHaveLength(0);
      const copia = await clave.guardar(FRASE, FRASE);
      const sobre = JSON.parse(copia.texto) as Record<string, unknown>;
      expect([sobre["v"], sobre["kdf"], sobre["fingerprint"]]).toEqual([
        1,
        "argon2id",
        clave.vista?.huella,
      ]);
      expect(copia.nombre).toBe("clave-mae-a.json");
      expect(copia.texto).not.toContain(FRASE);
    },
    PLAZO_KDF,
  );

  it("olvidarYa: sin condiciones (no hay copia obligatoria); borra la clave del módulo y pone a cero la memoria de su instancia", async () => {
    const { clave, instancias } = claveDePrueba();
    await clave.generar("a");
    const c = instancias[0];
    if (c === undefined) throw new Error("sin instancia");
    // La prueba ve la semilla en la memoria del módulo: si no, no probaría nada.
    expect(c.contiene(c.semilla)).toBe(true);
    expect(clave.olvidarYa()?.etiqueta).toBe("a");
    expect(clave.vista).toBeUndefined();
    // forget del asa, y después la instancia entera retirada: su memoria, toda a cero.
    const ops = c.llamadas.map((l) => l.op);
    expect(ops.slice(-2)).toEqual(["forget", "dispose"]);
    expect(c.contiene(c.semilla)).toBe(false);
    expect(c.memoria().every((b) => b === 0)).toBe(true);
    expect(() => c.m.generate()).toThrow(/retired/);
    // Otra clave, en otra instancia; olvidar sin clave no falla.
    await clave.generar("b");
    expect(instancias).toHaveLength(2);
    clave.olvidarYa();
    expect(clave.olvidarYa()).toBeUndefined();
  });

  it("guardar en el dispositivo: al SharedWorker solo va la clave envuelta (nunca la semilla), y abre otra vez la misma clave; la de otra huella, no", async () => {
    const { clave, instancias } = claveDePrueba();
    const v = await clave.generar("a");
    const c = instancias[0];
    if (c === undefined) throw new Error("sin instancia");
    const dado: ClaveEnvuelta[] = [];
    const vista = await clave.guardarEnDispositivo((e) => {
      dado.push(e);
      return Promise.resolve();
    });
    expect(vista.enDispositivo).toBe(true);
    expect(dado).toHaveLength(1);
    const e = dado[0] as ClaveEnvuelta;
    expect(esClaveEnvuelta(e)).toBe(true);
    expect(e.huella).toBe(v.huella);
    expect(Object.keys(e).sort()).toEqual(["cifrado", "envoltura", "huella", "iv", "v"]);
    // La semilla (la de la entropía fija de la prueba) no va en lo envuelto.
    expect(Buffer.from(e.cifrado).includes(Buffer.from(c.semilla))).toBe(false);
    expect(Buffer.from(e.iv).includes(Buffer.from(c.semilla))).toBe(false);
    // Un fallo al guardar se dice, y la clave no queda como guardada.
    const { clave: otra } = claveDePrueba();
    await otra.generar("b");
    await expect(
      otra.guardarEnDispositivo(() => Promise.reject(new Error("lleno"))),
    ).rejects.toThrow("lleno");
    expect(otra.vista?.enDispositivo).toBe(false);
    otra.olvidarYa();
    // Olvidada, se vuelve a abrir de lo envuelto: la misma huella, en una instancia nueva.
    clave.olvidarYa();
    const abierta = await clave.abrirDeDispositivo(e, v.huella);
    expect([abierta.huella, abierta.origen, abierta.enDispositivo]).toEqual([
      v.huella,
      "dispositivo",
      true,
    ]);
    expect(instancias).toHaveLength(2);
    clave.olvidarYa();
    // Pedida como de otra huella: no se abre, ni se crea una instancia.
    const otraHuella = `SHA256:${createHash("sha256").update("otra").digest("base64").replace(/=+$/, "")}`;
    expect(await fallo(clave.abrirDeDispositivo(e, otraHuella))).toBeInstanceOf(RegistroIlegible);
    expect(instancias).toHaveLength(2);
    // Alterada, tampoco.
    const alterada = { ...e, cifrado: Uint8Array.from(e.cifrado, (b, i) => (i === 0 ? b ^ 1 : b)) };
    expect(await fallo(clave.abrirDeDispositivo(alterada, v.huella))).toBeInstanceOf(
      RegistroIlegible,
    );
    expect(instancias).toHaveLength(2);
    expect(clave.vista).toBeUndefined();
  });

  it(
    "abrir una copia: la huella de la clave guardada; con otra frase o alterada, no (y su instancia, retirada)",
    async () => {
      const { clave, instancias } = claveDePrueba();
      const k = await clave.generar("a");
      const copia = await clave.guardar(FRASE, FRASE);
      await expect(clave.abrir(copia.texto, FRASE)).rejects.toThrow(FalloDeClave);
      clave.olvidarYa();

      const mala = await fallo(clave.abrir(copia.texto, FRASE + "x"));
      expect((mala as MaeCryptoError).code).toBe("open");
      expect(instancias[1]?.memoria().every((b) => b === 0)).toBe(true);
      const sobre = JSON.parse(copia.texto) as Record<string, string>;
      const ct = Buffer.from(sobre["ct"] ?? "", "base64");
      ct[0] = (ct[0] ?? 0) ^ 1;
      const alterada = JSON.stringify({ ...sobre, ct: ct.toString("base64") });
      expect(((await fallo(clave.abrir(alterada, FRASE))) as MaeCryptoError).code).toBe("open");
      // La huella de la cabecera va en los datos asociados: cambiarla tampoco abre.
      const otraHuella = JSON.stringify({
        ...sobre,
        fingerprint:
          "SHA256:" + createHash("sha256").update("otra clave").digest("base64").replace(/=+$/, ""),
      });
      expect(((await fallo(clave.abrir(otraHuella, FRASE))) as MaeCryptoError).code).toBe("open");
      expect(((await fallo(clave.abrir("no es una copia", FRASE))) as MaeCryptoError).code).toBe(
        "not-an-envelope",
      );
      expect(clave.vista).toBeUndefined();

      const abierta = await clave.abrir(copia.texto, FRASE);
      expect([abierta.huella, abierta.origen, abierta.enDispositivo]).toEqual([
        k.huella,
        "abierta",
        false,
      ]);
      clave.olvidarYa();
      expect(clave.vista).toBeUndefined();
    },
    PLAZO_KDF,
  );
});

/** Una promesa que se resuelve a mano. */
function diferida<T>() {
  let ok: (v: T) => void = () => undefined;
  const p = new Promise<T>((r) => {
    ok = r;
  });
  return { p, ok };
}

const aCero = (c: Prueba): boolean => c.memoria().every((b) => b === 0);

/** La ventana y el documento de mentira de vigilarSalidas, y lo que dijo. */
function salidas(clave: ClaveEnMemoria, relojes?: { monotono: () => number; pared: () => number }) {
  const ventana = new EventTarget();
  const documento = new EventTarget();
  const dichos: Olvido[] = [];
  vigilarSalidas(clave, {
    ventana,
    documento,
    olvidada: (o) => dichos.push(o),
    ...(relojes === undefined ? {} : { relojes }),
  });
  return { ventana, documento, dichos };
}

/**
 * Un evento como los de quien usa la página (isTrusted): en Node ninguno lo es, y el de un script
 * (dispatchEvent) tampoco en el navegador.
 */
function deQuienLaUsa(tipo: string): Event {
  return Object.defineProperty(new Event(tipo), "isTrusted", { value: true });
}

/** Los relojes de mentira de vigilarSalidas: todo lo falso de Vitest, también performance. */
const FALSOS = ["setTimeout", "clearTimeout", "Date", "performance"] as const;

describe("las salidas: olvidar no espera, y la clave se olvida sola al salir y sin actividad", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("pagehide, también hacia la caché de ida y vuelta (persisted): la clave, olvidada (forget y dispose, la memoria a cero), tenga copia o no", async () => {
    for (const persisted of [true, false]) {
      const { clave, instancias } = claveDePrueba();
      const s = salidas(clave);
      await clave.generar("a");
      const c = instancias[0];
      if (c === undefined) throw new Error("sin instancia");
      expect(c.contiene(c.semilla)).toBe(true);
      s.ventana.dispatchEvent(Object.assign(new Event("pagehide"), { persisted }));
      expect(clave.vista).toBeUndefined();
      expect(c.llamadas.map((l) => l.op).slice(-2)).toEqual(["forget", "dispose"]);
      expect(aCero(c)).toBe(true);
      expect(s.dichos.map((d) => [d.motivo, d.vista?.etiqueta])).toEqual([["salida", "a"]]);
    }
  });

  it("freeze (Chromium congela las pestañas de fondo): la clave, olvidada", async () => {
    const { clave, instancias } = claveDePrueba();
    const s = salidas(clave);
    await clave.generar("a");
    s.documento.dispatchEvent(new Event("freeze"));
    expect(clave.vista).toBeUndefined();
    expect(instancias[0] !== undefined && aCero(instancias[0])).toBe(true);
    expect(s.dichos.map((d) => d.motivo)).toEqual(["salida"]);
  });

  it("INACTIVIDAD_MS: diez minutos (ADR-0017), por debajo de los 15 de NIST SP 800-63B para AAL3", () => {
    expect(INACTIVIDAD_MS).toBe(10 * 60_000);
    expect(INACTIVIDAD_MS).toBeLessThan(15 * 60_000);
  });

  it("sin actividad durante INACTIVIDAD_MS, la clave se olvida y se dice; el teclado y el puntero lo aplazan", async () => {
    vi.useFakeTimers({ toFake: [...FALSOS] });
    const { clave, instancias } = claveDePrueba();
    const s = salidas(clave);
    await clave.generar("a");
    vi.advanceTimersByTime(INACTIVIDAD_MS - 60_000);
    s.ventana.dispatchEvent(deQuienLaUsa("keydown"));
    vi.advanceTimersByTime(INACTIVIDAD_MS - 1_000);
    expect(clave.vista).toBeDefined();
    s.ventana.dispatchEvent(deQuienLaUsa("pointerdown"));
    vi.advanceTimersByTime(INACTIVIDAD_MS - 1_000);
    expect(clave.vista).toBeDefined();
    expect(s.dichos).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(clave.vista).toBeUndefined();
    expect(instancias[0] !== undefined && aCero(instancias[0])).toBe(true);
    expect(s.dichos.map((d) => [d.motivo, d.vista?.huella])).toEqual([
      ["inactividad", expect.stringMatching(/^SHA256:/)],
    ]);
  });

  it("si el temporizador no corrió (pestaña de fondo; equipo suspendido, con el reloj monótono parado o no), al volver (visibilitychange, pageshow, focus) se olvida antes de nada", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const monotonoSigue of [true, false]) {
      for (const [donde, tipo] of [
        ["documento", "visibilitychange"],
        ["ventana", "pageshow"],
        ["ventana", "focus"],
      ] as const) {
        const t = { monotono: 0, pared: 1_000_000 };
        const { clave } = claveDePrueba();
        const s = salidas(clave, { monotono: () => t.monotono, pared: () => t.pared });
        await clave.generar("a");
        s[donde].dispatchEvent(new Event(tipo));
        expect(clave.vista).toBeDefined();
        // Los relojes pasan sin que corra ningún temporizador; con el equipo suspendido, el
        // monótono de algunos navegadores se para, y el de pared no.
        t.pared += INACTIVIDAD_MS + 1;
        if (monotonoSigue) t.monotono += INACTIVIDAD_MS + 1;
        s[donde].dispatchEvent(new Event(tipo));
        expect(clave.vista, `${tipo}, monótono ${String(monotonoSigue)}`).toBeUndefined();
        expect(s.dichos.map((d) => d.motivo)).toEqual(["inactividad"]);
      }
    }
  });

  it("la actividad de un script (dispatchEvent, sin isTrusted) no aplaza el plazo", async () => {
    vi.useFakeTimers({ toFake: [...FALSOS] });
    const { clave } = claveDePrueba();
    const s = salidas(clave);
    await clave.generar("a");
    vi.advanceTimersByTime(INACTIVIDAD_MS - 1_000);
    for (const tipo of ["keydown", "pointerdown", "input", "wheel"]) {
      s.ventana.dispatchEvent(new Event(tipo));
    }
    vi.advanceTimersByTime(1_000);
    expect(clave.vista).toBeUndefined();
    expect(s.dichos.map((d) => d.motivo)).toEqual(["inactividad"]);
  });

  it("la hora del equipo hacia atrás (Date.now) no alarga el plazo: lo mide también un reloj monótono", async () => {
    vi.useFakeTimers({ toFake: [...FALSOS] });
    const { clave } = claveDePrueba();
    const s = salidas(clave);
    await clave.generar("a");
    vi.advanceTimersByTime(INACTIVIDAD_MS - 1_000);
    // Una hora atrás: performance.now sigue, Date.now no.
    vi.setSystemTime(Date.now() - 3_600_000);
    vi.advanceTimersByTime(1_000);
    expect(clave.vista).toBeUndefined();
    expect(s.dichos.map((d) => d.motivo)).toEqual(["inactividad"]);
  });

  it("si forget y dispose fallan, la clave se olvida igual: la salida lo dice (con su vista), y a la consola solo va el nombre del fallo, no su texto", async () => {
    const c = criptoDePrueba();
    const secreto = `fallo-con-${TOKEN}`;
    const rota = new Proxy(c.espia, {
      get(t, k, r) {
        if (k === "forget" || k === "dispose") {
          return () => {
            throw new Error(secreto);
          };
        }
        return Reflect.get(t, k, r) as unknown;
      },
    });
    const consola = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const salir of ["pagehide", "olvidar"] as const) {
        const clave = new ClaveEnMemoria(() => Promise.resolve(rota as Cripto));
        const s = salidas(clave);
        const v = await clave.generar("a");
        if (salir === "pagehide") {
          s.ventana.dispatchEvent(new Event("pagehide"));
          expect(s.dichos.map((d) => [d.motivo, d.vista?.huella])).toEqual([["salida", v.huella]]);
        } else {
          expect(clave.olvidarYa()?.huella).toBe(v.huella);
        }
        expect(clave.vista).toBeUndefined();
      }
      const dicho = JSON.stringify(consola.mock.calls);
      expect(dicho).toContain("forget");
      expect(dicho).toContain("dispose");
      expect(dicho).not.toContain(TOKEN);
    } finally {
      consola.mockRestore();
    }
  });

  it("olvidar con la vinculación presentada y sin respuesta: la vista dice que pudo hacerse; cancelada antes de presentarse (en el reto), no", async () => {
    const d = new DemonioDeVinculacion(ISS, SUB, AUD);
    const { v } = vinculadorCon(d);
    for (const colgado of ["reto", "vincular"] as const) {
      const { clave } = claveDePrueba();
      const presentada = diferida<undefined>();
      const vinculador: Vinculador = {
        reto: (h) => (colgado === "reto" ? new Promise(() => undefined) : v.reto(h)),
        vincular: () => {
          presentada.ok(undefined);
          return new Promise(() => undefined);
        },
      };
      await clave.generar("a");
      void clave.vincular(vinculador).catch(() => undefined);
      if (colgado === "vincular") await presentada.p;
      else await new Promise((r) => setTimeout(r, 0));
      const olvidada = clave.olvidarYa();
      if (colgado === "vincular") expect(olvidada?.vinculacionIncierta).toBe(true);
      else expect(olvidada?.vinculacionIncierta).not.toBe(true);
    }
    expect(SI_SE_VINCULO).toBe(
      "si la vinculación llegó a hacerse, un administrador tiene que desvincularla",
    );
  });

  it("la vinculación sin respuesta a tiempo lo dice (pudo hacerse), y una negativa después no lo borra; el reto sin respuesta, no; una negativa sola, tampoco", async () => {
    const d = new DemonioDeVinculacion(ISS, SUB, AUD);
    const { v } = vinculadorCon(d);
    const negativa = new ErrorDelDemonio("/identity/bind", 409, "binding_conflict", "subject");
    const con = (vincular: () => Promise<never>): Vinculador => ({
      reto: (h) => v.reto(h),
      vincular,
    });

    const { clave } = claveDePrueba();
    await clave.generar("a");
    const plazo = await fallo(clave.vincular(con(() => Promise.reject(new SinRespuesta(TOKEN)))));
    expect(mensajeDeError(plazo)).toContain(SI_SE_VINCULO);
    expect(mensajeDeError(plazo)).not.toContain(TOKEN);
    expect(clave.vista?.vinculacionIncierta).toBe(true);
    // Otra vez, y el demonio dice que no (quizá porque la primera se hizo): sigue sin saberse.
    await fallo(clave.vincular(con(() => Promise.reject(negativa))));
    expect(clave.olvidarYa()?.vinculacionIncierta).toBe(true);

    // Una negativa sola: el demonio no vinculó.
    await clave.generar("b");
    await fallo(clave.vincular(con(() => Promise.reject(negativa))));
    expect(clave.vista?.vinculacionIncierta).toBe(false);
    clave.olvidarYa();

    // El reto sin respuesta: no se presentó nada.
    await clave.generar("c");
    const sinReto = await fallo(
      clave.vincular({
        reto: () => Promise.reject(new SinRespuesta("reto")),
        vincular: () => Promise.reject(new Error("no se presenta")),
      }),
    );
    expect(mensajeDeError(sinReto)).not.toContain(SI_SE_VINCULO);
    expect(clave.vista?.vinculacionIncierta).not.toBe(true);
  });

  it("olvidar con la vinculación colgada: no espera, cancela la petición (su señal) y se puede generar otra; también si el vinculador no oye la señal", async () => {
    for (const oye of [true, false]) {
      const { clave, instancias } = claveDePrueba();
      const senales: AbortSignal[] = [];
      const colgado: Vinculador = {
        reto: (_h, senal) => {
          if (senal !== undefined) senales.push(senal);
          return new Promise<RetoDeLaSesion>((_ok, mal) => {
            if (oye) {
              senal?.addEventListener("abort", () => {
                mal(senal.reason as Error);
              });
            }
          });
        },
        vincular: () => new Promise(() => undefined),
      };
      await clave.generar("a");
      const enCurso = clave.vincular(colgado);
      await Promise.resolve();
      expect(senales.map((x) => x.aborted)).toEqual([false]);
      clave.olvidarYa();
      expect(clave.vista).toBeUndefined();
      expect(instancias[0] !== undefined && aCero(instancias[0])).toBe(true);
      expect(senales.map((x) => x.aborted)).toEqual([true]);
      if (oye) expect(await fallo(enCurso)).toBeInstanceOf(FalloDeClave);
      // Lo colgado no deja la página ocupada.
      await clave.generar("b");
      expect(clave.vista?.etiqueta).toBe("b");
    }
  });

  it("una vinculación que acaba después de olvidar no deja la clave como vinculada", async () => {
    const { clave } = claveDePrueba();
    const d = new DemonioDeVinculacion(ISS, SUB, AUD);
    const { v } = vinculadorCon(d);
    const tarde = diferida<undefined>();
    const lento: Vinculador = {
      reto: (h) => v.reto(h),
      vincular: async (c) => {
        await tarde.p;
        return v.vincular(c);
      },
    };
    await clave.generar("a");
    const enCurso = clave.vincular(lento);
    await new Promise((r) => setTimeout(r, 0));
    clave.olvidarYa();
    tarde.ok(undefined);
    expect(await fallo(enCurso)).toBeInstanceOf(FalloDeClave);
    expect(clave.vista).toBeUndefined();
  });

  it("una salida mientras se crea la instancia: no queda ninguna clave, y la instancia nueva se retira sin generar", async () => {
    const c = criptoDePrueba();
    const d = diferida<Cripto>();
    const clave = new ClaveEnMemoria(() => d.p);
    const s = salidas(clave);
    const g = clave.generar("a");
    s.ventana.dispatchEvent(new Event("pagehide"));
    d.ok(c.espia);
    expect(await fallo(g)).toBeInstanceOf(FalloDeClave);
    expect(clave.vista).toBeUndefined();
    const ops = c.llamadas.map((l) => l.op);
    expect(ops).not.toContain("generate");
    expect(ops).toContain("dispose");
  });

  it("si la forma pública falla después de generate, la instancia se retira (su memoria, a cero) y no queda clave", async () => {
    const c = criptoDePrueba();
    const rota = new Proxy(c.espia, {
      get(t, k, r) {
        if (k === "generate") return () => ({ ...t.generate(), public_key: "no-es-una-clave" });
        return Reflect.get(t, k, r) as unknown;
      },
    });
    const clave = new ClaveEnMemoria(() => Promise.resolve(rota as Cripto));
    expect(await fallo(clave.generar("a"))).toBeInstanceOf(Error);
    expect(clave.vista).toBeUndefined();
    expect(c.llamadas.map((l) => l.op)).toEqual(["generate", "dispose"]);
    expect(aCero(c)).toBe(true);
  });

  it("lo que se dice al olvidarla sola a medio paso: por qué, y que se vuelva a probar; el enlace de la copia vive un minuto (clave.spec.ts lo escribe)", () => {
    const vista = {
      huella: "SHA256:x",
      publica: "p",
      etiqueta: "a",
      origen: "generada" as const,
      enDispositivo: true,
    };
    expect(avisoDeOlvido({ motivo: "inactividad", vista })).toBe(
      "The key was forgotten from this page after 10 minutes without activity: what was in progress was cancelled. Try again.",
    );
    expect(avisoDeOlvido({ motivo: "salida", vista })).toBe(
      "The key was forgotten from this page when you left: what was in progress was cancelled. Try again.",
    );
    expect(VIDA_ENLACE_COPIA_MS).toBe(60_000);
  });

  it("el plazo de la sesión, dicho sin su texto", () => {
    expect(mensajeDeError(new SinRespuesta(`x ${TOKEN}`))).toBe(
      "La sesión o el demonio no contestaron a tiempo. Vuelve a probar.",
    );
  });
});

describe("nada en los almacenes del navegador", () => {
  let restaurar: () => void = () => undefined;
  afterEach(() => {
    restaurar();
  });

  it(
    "en todo el flujo (generar, vincular, guardar en el dispositivo, la copia, olvidar, abrir, olvidar) nadie toca localStorage, sessionStorage, IndexedDB, la caché ni las cookies",
    async () => {
      const espia = espiarAlmacenes();
      restaurar = espia.restaurar;
      const { clave } = claveDePrueba();
      const { v } = vinculadorCon(new DemonioDeVinculacion(ISS, SUB, AUD));
      await clave.generar("a");
      await clave.vincular(v);
      // Lo que se guarda en el dispositivo va al SharedWorker (aquí, a una función): la página no
      // toca ningún almacén.
      await clave.guardarEnDispositivo(() => Promise.resolve());
      const copia = await clave.guardar(FRASE, FRASE);
      clave.olvidarYa();
      await clave.abrir(copia.texto, FRASE);
      clave.olvidarYa();
      expect(espia.tocados).toEqual([]);
    },
    PLAZO_KDF,
  );
});

/** Un error de mae-crypto como el del cargador (sus tipos no declaran el constructor). */
const errorCripto = (op: string, code: string, mensaje: string): MaeCryptoError =>
  new (MaeCryptoError as unknown as new (o: string, c: string, m: string) => MaeCryptoError)(
    op,
    code,
    mensaje,
  );

describe("los errores no llevan secretos", () => {
  it("un error de mae-crypto, por su código; uno del demonio, por su estado y su tipo; cualquier otro, por su nombre: nunca su texto", () => {
    const secreto = `${FRASE} ${TOKEN}`;
    const casos: unknown[] = [
      errorCripto("backupOpen", "open", secreto),
      errorCripto("signChallenge", "other-audience", secreto),
      errorCripto("x", "un-codigo-nuevo", secreto),
      new ErrorDelDemonio(`/identity/bind ${secreto}`, 409, "binding_conflict", "subject"),
      new ErrorDelDemonio(`/identity/bind ${secreto}`, 403, "challenge_mismatch"),
      new ErrorDelDemonio(`/identity/bind ${secreto}`, 403, "identity_not_bound"),
      new ErrorDelDemonio(`/identity/bind ${secreto}`, 500),
      new Error(secreto),
      new TypeError(secreto),
      secreto,
    ];
    for (const e of casos) {
      const m = mensajeDeError(e);
      expect(
        m.includes(FRASE) || m.includes(TOKEN),
        `el mensaje de ${String(casos.indexOf(e))}`,
      ).toBe(false);
    }
    expect(mensajeDeError(casos[0])).toBe(KEY_TEXT.en.fraseNoAbre);
    expect(mensajeDeError(casos[1])).toMatch(/otro demonio/);
    expect(mensajeDeError(casos[3])).toMatch(
      /ya está vinculada a otra clave.*\(409 binding_conflict\)/,
    );
    expect(mensajeDeError(casos[4])).toMatch(/audiencia.*\(403 challenge_mismatch\)/);
    expect(mensajeDeError(casos[5])).toMatch(/no está vinculada/);
  });

  it(
    "los fallos de verdad del flujo (frase, copia alterada, reto malicioso, conflicto) tampoco",
    async () => {
      const { clave } = claveDePrueba();
      const d = new DemonioDeVinculacion(ISS, SUB, AUD);
      const { v } = vinculadorCon(d);
      const mensajes: string[] = [];
      const anotar = async (p: Promise<unknown>) => {
        mensajes.push(mensajeDeError(await fallo(p)));
      };
      await clave.generar("a");
      await anotar(clave.guardar(FRASE, FRASE + "?"));
      await clave.vincular(v);
      const copia = await clave.guardar(FRASE, FRASE);
      clave.olvidarYa();
      await anotar(clave.abrir(copia.texto, `${FRASE}-otra`));
      await clave.generar("b");
      await anotar(clave.vincular(v));
      d.retoDado = { aud: "https://otro.example" };
      clave.olvidarYa();
      await clave.generar("c");
      await anotar(clave.vincular(v));
      expect(mensajes).toHaveLength(4);
      for (const m of mensajes) expect(m.includes(FRASE)).toBe(false);
      expect(mensajes[2]).toMatch(/409 binding_conflict/);
    },
    PLAZO_KDF,
  );
});

describe("la carga de mae-crypto (src/mae-crypto/cargar.ts)", () => {
  it("la huella que acepta es la de vendor/mae-crypto/fijado.env", () => {
    expect(WASM_SHA256).toBe(/^WASM_SHA256=(.+)$/m.exec(fijado)?.[1]);
  });

  it("instancia los bytes fijados, de una copia; otros bytes, no", async () => {
    const bytes = WASM.buffer.slice(WASM.byteOffset, WASM.byteOffset + WASM.byteLength);
    const m = await cargarMaeCrypto(bytes);
    expect(m.version().challenge_domain).toBe("mae-identity-binding-v1");
    m.dispose();
    const otro = new Uint8Array(bytes.slice(0));
    otro[otro.length - 1] = (otro[otro.length - 1] ?? 0) ^ 1;
    await expect(cargarMaeCrypto(otro.buffer)).rejects.toThrow(HuellaIncorrecta);
  });

  it("instancia con el azar del navegador (crypto.getRandomValues), nunca con otra entropía, la nombre como la nombre", async () => {
    // La clave de cargarMaeCrypto tiene que ser la que sale de lo que da crypto.getRandomValues: si el
    // cargador pasara otra entropía (con el nombre de la opción a la vista o calculado), no lo sería.
    const bytes = WASM.buffer.slice(WASM.byteOffset, WASM.byteOffset + WASM.byteLength);
    const azar = entropiaFija(0x5a);
    const espia = vi
      .spyOn(globalThis.crypto, "getRandomValues")
      .mockImplementation(<T extends ArrayBufferView | null>(v: T): T => {
        if (v !== null) azar.randomFill(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
        return v;
      });
    try {
      const m = await cargarMaeCrypto(bytes);
      const k = m.generate();
      m.dispose();
      expect(espia).toHaveBeenCalled();
      const referencia = instantiate(WASM, entropiaFija(0x5a).opciones);
      expect(k.fingerprint).toBe(referencia.generate().fingerprint);
      referencia.dispose();
    } finally {
      espia.mockRestore();
    }
  });

  it("el texto canónico del reto de las pruebas es el que acepta mae-crypto", () => {
    const m = instantiate(WASM);
    try {
      const k = m.generate();
      const texto = textoDeReto({
        iss: ISS,
        sub: SUB,
        aud: AUD,
        fingerprint: k.fingerprint,
        nonce: "n".repeat(43),
        expires_at: Math.floor(Date.now() / 1000) + 60,
      });
      const c = m.checkChallenge({
        key: k.key,
        issuer: ISS,
        subject: SUB,
        audience: AUD,
        challenge: texto,
      });
      expect(c.aud).toBe(AUD);
    } finally {
      m.dispose();
    }
  });
});
