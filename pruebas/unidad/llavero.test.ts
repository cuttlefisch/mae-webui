// SPDX-License-Identifier: GPL-3.0-or-later
// La clave para editar en el SharedWorker (src/editor/llavero.ts; ADR-0017, enmienda del 2026-11-21),
// con el mae-crypto de verdad (vendor/mae-crypto): solo se queda la de la cuenta de la sesión; firma lo
// que verifica el demonio; se olvida (forget y dispose) en cada salida, a los 15 minutos sin editar y
// a las 12 horas; y a quien escucha solo le llega si está abierta y su huella.
import { huellaCorta, TEXTOS_CLAVE } from "../../src/editor/textos-clave.ts";
import { almacenEnMemoria } from "../../src/editor/copias-dispositivo.ts";
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { instantiate, type MaeCrypto } from "mae-crypto";
import {
  INACTIVIDAD_MS,
  Llavero,
  MENSAJE_OTRA_CUENTA,
  TOTAL_MS,
  type CriptoDeFirma,
  type EstadoLlavero,
} from "../../src/editor/llavero.ts";
import { ControlClave, MAX_COPIA, type DeClave } from "../../src/editor/clave-trabajador.ts";
import type { PuertoSesion } from "../../src/editor/sesion.ts";

const WASM = readFileSync(new URL("../../vendor/mae-crypto/mae_crypto_wasm.wasm", import.meta.url));
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const FRASE = "una frase de prueba bastante larga";

/** Una clave y su copia (con un KDF barato: es una prueba), hechas con otra instancia. */
function copiaDePrueba(): { copia: string; huella: string; publica: string } {
  const m = instantiate(WASM);
  const k = m.generate();
  const copia = m.backupSeal({ key: k.key, passphrase: FRASE, kdf: { m: 19456, t: 2, p: 1 } });
  m.dispose();
  return { copia, huella: k.fingerprint, publica: k.public_key };
}
const UNA = copiaDePrueba();
const OTRA = copiaDePrueba();

/** Un reloj y unos temporizadores de mentira. */
function reloj() {
  let t = 1_000_000;
  const pendientes = new Map<number, { cuando: number; f: () => void }>();
  let n = 0;
  return {
    ahora: () => t,
    temporizar: (f: () => void, ms: number) => {
      pendientes.set(++n, { cuando: t + ms, f });
      return n;
    },
    cancelar: (id: unknown) => {
      pendientes.delete(id as number);
    },
    avanzar(ms: number) {
      t += ms;
      for (const [id, p] of [...pendientes]) {
        if (p.cuando <= t) {
          pendientes.delete(id);
          p.f();
        }
      }
    },
    saltar(ms: number) {
      t += ms;
    },
  };
}

/** Un llavero con mae-crypto de verdad, contando forget y dispose de cada instancia. */
function montar() {
  const r = reloj();
  const instancias: { m: MaeCrypto; forget: number; dispose: number }[] = [];
  const ll = new Llavero({
    cargar: () => {
      const m = instantiate(WASM);
      const i = { m, forget: 0, dispose: 0 };
      instancias.push(i);
      const c: CriptoDeFirma = {
        backupOpen: (q) => m.backupOpen(q),
        signOp: (q) => m.signOp(q),
        signManifestOp: (q) => m.signManifestOp(q),
        signRollbackOp: (q) => m.signRollbackOp(q),
        forget: (k) => {
          i.forget++;
          m.forget(k);
        },
        dispose: () => {
          i.dispose++;
          m.dispose();
        },
      };
      return Promise.resolve(c);
    },
    ahora: r.ahora,
    temporizar: r.temporizar,
    cancelar: r.cancelar,
  });
  const estados: EstadoLlavero[] = [];
  ll.alCambiar((e) => estados.push(e));
  return { ll, r, instancias, estados };
}

const OP = {
  kb: "kb-alpha",
  nodo: "concept:buffer",
  baseSv: b64(Uint8Array.from([1, 2, 0, 255])),
  epoca: 18446744073709551615n,
  update: b64(Uint8Array.from([0, 1, 2, 3, 0, 9])),
};

describe("Llavero: las operaciones de lista (crear, renombrar, borrar una página)", () => {
  it("sin clave, nada; con ella, el alta lleva el título y la baja no; las firma la clave abierta", async () => {
    const { ll } = montar();
    const id = "5f0c2a9e-8d1b-4c3e-9a7f-2b6d4e8c1a03";
    expect(
      ll.firmarManifiesto({ kb: "kb-hv", nodo: id, accion: "add", titulo: "T", epoca: 0n }),
    ).toBeNull();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    const alta = ll.firmarManifiesto({
      kb: "kb-hv",
      nodo: id,
      accion: "add",
      titulo: "Lista",
      epoca: 3n,
    });
    expect(alta).toMatchObject({
      kb_id: "kb-hv",
      node_id: id,
      action: "add",
      title: "Lista",
      author: UNA.huella,
      epoch: "3",
    });
    expect(alta?.sig).toMatch(/^[A-Za-z0-9+/]+=*$/);
    const baja = ll.firmarManifiesto({
      kb: "kb-hv",
      nodo: id,
      accion: "remove",
      titulo: "no va",
      epoca: 3n,
    });
    expect(baja).toMatchObject({ action: "remove", title: "" });
  });
});

describe("Restaurar una versión (mae-crypto 0.5.0, signRollbackOp; ADR-116 P4 de MAE)", () => {
  const datos = JSON.parse(
    readFileSync(new URL("../datos/historial/rollback.json", import.meta.url), "utf8"),
  ) as {
    vector: { canonical: string; params: Record<string, unknown> & { sig: string } };
  };

  it("el módulo fijado da el vector de MAE: la semilla 0x5a firma esos bytes con esa firma", () => {
    const m = instantiate(WASM);
    const k = m.importSeed(Buffer.alloc(32, 0x5a).toString("base64"));
    const v = datos.vector.params;
    const signed = m.signRollbackOp({
      key: k.key,
      kb_id: v["kb_id"] as string,
      node_id: v["node_id"] as string,
      seq: v["seq"] as number,
      base_seq: v["base_seq"] as number,
      epoch: v["epoch"] as string,
      issued_at: v["issued_at"] as number,
    });
    expect(signed.sig).toBe(v.sig);
    expect(signed.author_pubkey).toBe(v["author_pubkey"]);
    const unsigned = m.rollbackOpCanonicalBytes({
      kb_id: signed.kb_id,
      node_id: signed.node_id,
      seq: signed.seq,
      base_seq: signed.base_seq,
      epoch: signed.epoch,
      issued_at: signed.issued_at,
      author_pubkey: signed.author_pubkey,
    });
    expect(unsigned.canonical).toBe(datos.vector.canonical);
    m.dispose();
  });

  it("sin clave, nada; con ella, firma lo de la sesión con la clave abierta, y la firma verifica", async () => {
    const { ll } = montar();
    const req = {
      kb: "kb-hv",
      node: "8a1d7c2e-3b4f-4a5e-9c6d-0e1f2a3b4c5d",
      seq: 1,
      baseSeq: 3,
      epoch: 4n,
    };
    expect(ll.signRollback(req)).toBeNull();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    const signed = ll.signRollback(req);
    expect(signed).toMatchObject({
      kb_id: "kb-hv",
      node_id: req.node,
      seq: 1,
      base_seq: 3,
      epoch: "4",
      author: UNA.huella,
    });
    if (signed === null) throw new Error("sin firma");
    // La firma, comprobada fuera de mae-crypto: Ed25519 sobre los bytes canónicos.
    const m = instantiate(WASM);
    const { canonical } = m.rollbackOpCanonicalBytes({
      kb_id: signed.kb_id,
      node_id: signed.node_id,
      seq: signed.seq,
      base_seq: signed.base_seq,
      epoch: signed.epoch,
      issued_at: signed.issued_at,
      author_pubkey: signed.author_pubkey,
    });
    m.dispose();
    const publica = createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(signed.author_pubkey, "base64"),
      ]),
      format: "der",
      type: "spki",
    });
    expect(
      verify(null, Buffer.from(canonical, "base64"), publica, Buffer.from(signed.sig, "base64")),
    ).toBe(true);
  });
});

describe("Llavero", () => {
  it("abre la copia de la cuenta de la sesión y firma lo que verifica el demonio (la época, tal cual)", async () => {
    const { ll, estados } = montar();
    expect(ll.firmar(OP)).toBeNull();
    expect(await ll.abrir(UNA.copia, FRASE, () => UNA.huella)).toEqual({
      abierta: true,
      huella: UNA.huella,
    });
    const h = ll.firmar(OP);
    expect(h).not.toBeNull();
    expect(h?.author).toBe(UNA.huella);
    expect(h?.epoch).toBe("18446744073709551615");
    const v = instantiate(WASM);
    expect(
      v.verifyOp({
        kb_id: OP.kb,
        node_id: OP.nodo,
        base_sv: OP.baseSv,
        epoch: h?.epoch ?? "",
        update: OP.update,
        issued_at: h?.issued_at ?? 0,
        author_pubkey: h?.author_pubkey ?? "",
        sig: h?.sig ?? "",
      }),
    ).toBe(true);
    // A quien escucha: si está abierta y su huella, nada más.
    expect(estados).toEqual([{ abierta: true, huella: UNA.huella }]);
  });

  it("la de otra cuenta no se queda: se olvida en el acto y lo dice", async () => {
    const { ll, instancias, estados } = montar();
    await expect(ll.abrir(OTRA.copia, FRASE, () => UNA.huella)).rejects.toThrow(
      MENSAJE_OTRA_CUENTA,
    );
    expect(ll.estado).toEqual({ abierta: false, motivo: "otra-cuenta" });
    expect(ll.firmar(OP)).toBeNull();
    expect(instancias[0]).toMatchObject({ forget: 1, dispose: 1 });
    expect(estados).toEqual([{ abierta: false, motivo: "otra-cuenta" }]);
    // Sin principal (aún no hay session/hello), tampoco.
    await expect(ll.abrir(UNA.copia, FRASE, () => undefined)).rejects.toThrow(MENSAJE_OTRA_CUENTA);
    expect(ll.firmar(OP)).toBeNull();
  });

  it("una frase que no es la, nada abierto y la instancia vaciada", async () => {
    const { ll, instancias } = montar();
    await expect(
      ll.abrir(UNA.copia, "otra frase bastante larga", () => UNA.huella),
    ).rejects.toThrow();
    expect(ll.estado.abierta).toBe(false);
    expect(instancias[0]?.dispose).toBe(1);
  });

  it("olvidar: forget y dispose, y ya no firma; abrir otra vez olvida la de antes", async () => {
    const { ll, instancias, estados } = montar();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    expect(instancias[0]).toMatchObject({ forget: 1, dispose: 1 });
    ll.olvidar("pedido");
    expect(instancias[1]).toMatchObject({ forget: 1, dispose: 1 });
    expect(ll.firmar(OP)).toBeNull();
    expect(estados.at(-1)).toEqual({ abierta: false, motivo: "pedido" });
  });

  it("15 minutos sin editar la olvidan; una edición antes los vuelve a contar", async () => {
    const { ll, r, estados } = montar();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    r.avanzar(INACTIVIDAD_MS - 60_000);
    ll.actividad();
    r.avanzar(INACTIVIDAD_MS - 60_000);
    expect(ll.estado.abierta).toBe(true);
    r.avanzar(60_000);
    expect(ll.estado).toEqual({ abierta: false, motivo: "inactividad" });
    expect(estados.at(-1)).toEqual({ abierta: false, motivo: "inactividad" });
  });

  it("a las 12 horas se olvida aunque se siga editando", async () => {
    const { ll, r } = montar();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    for (let t = 10 * 60_000; t < TOTAL_MS; t += 10 * 60_000) {
      r.avanzar(10 * 60_000);
      ll.actividad();
    }
    expect(ll.estado.abierta).toBe(true);
    r.avanzar(10 * 60_000);
    expect(ll.estado).toEqual({ abierta: false, motivo: "doce-horas" });
  });

  it("pasado un tope sin que llegue el temporizador, tampoco firma una operación de lista", async () => {
    const { ll, r } = montar();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    r.saltar(INACTIVIDAD_MS);
    expect(ll.firmarManifiesto({ kb: "kb-hv", nodo: "n", accion: "remove", epoca: 0n })).toBeNull();
    expect(ll.estado).toEqual({ abierta: false, motivo: "inactividad" });
  });

  it("pasado un tope sin que llegue el temporizador, tampoco firma restaurar una versión", async () => {
    const { ll, r } = montar();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    r.saltar(INACTIVIDAD_MS);
    expect(ll.signRollback({ kb: "kb-hv", node: "n", seq: 1, baseSeq: 2, epoch: 0n })).toBeNull();
    expect(ll.estado).toEqual({ abierta: false, motivo: "inactividad" });
  });

  it("pasado un tope sin que llegue el temporizador (un portátil dormido), no firma: la olvida al pedirlo", async () => {
    const { ll, r, instancias } = montar();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    r.saltar(INACTIVIDAD_MS);
    expect(ll.firmar(OP)).toBeNull();
    expect(ll.estado).toEqual({ abierta: false, motivo: "inactividad" });
    expect(instancias[0]).toMatchObject({ forget: 1, dispose: 1 });
  });

  it("otro principal en la sesión la olvida; el mismo, no", async () => {
    const { ll } = montar();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    ll.principal(UNA.huella);
    expect(ll.estado.abierta).toBe(true);
    ll.principal(OTRA.huella);
    expect(ll.estado).toEqual({ abierta: false, motivo: "principal" });
  });

  it("abrir otra que no abre cierra la de antes, y lo dice (ninguna pestaña cree que sigue abierta)", async () => {
    const { ll, estados } = montar();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    await expect(
      ll.abrir(UNA.copia, "no es la frase de esta copia", () => UNA.huella),
    ).rejects.toThrow();
    expect(ll.estado.abierta).toBe(false);
    expect(estados).toEqual([{ abierta: true, huella: UNA.huella }, { abierta: false }]);
  });

  it("el principal se mira después de abrirla: si cambió mientras se cargaba, no se queda", async () => {
    const { ll } = montar();
    let principal: string | undefined = UNA.huella;
    const p = ll.abrir(UNA.copia, FRASE, () => principal);
    principal = OTRA.huella;
    await expect(p).rejects.toThrow(MENSAJE_OTRA_CUENTA);
    expect(ll.estado.abierta).toBe(false);
  });

  it("olvidar mientras se abre la anula: no queda nada abierto", async () => {
    const { ll, instancias } = montar();
    const p = ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    ll.olvidar("sesion");
    await expect(p).rejects.toThrow();
    expect(ll.estado.abierta).toBe(false);
    expect(ll.firmar(OP)).toBeNull();
    expect(instancias[0]?.dispose).toBe(1);
  });
});

describe("ControlClave: el puerto entre las pestañas y el SharedWorker", () => {
  function puerto() {
    const recibido: DeClave[] = [];
    let oyente: ((e: MessageEvent) => void) | undefined;
    const p: PuertoSesion = {
      postMessage: (m) => recibido.push(m as DeClave),
      addEventListener: (_t, f) => {
        oyente = f;
      },
    };
    const mandar = async (m: unknown) => {
      oyente?.({ data: m } as MessageEvent);
      await new Promise((r) => setTimeout(r, 20));
    };
    return { p, recibido, mandar };
  }

  it("abre con la copia y la frase; a las pestañas solo llega si está abierta y su huella, nunca la copia, la frase ni la clave", async () => {
    const { ll } = montar();
    let firma: boolean | undefined = undefined;
    const c = new ControlClave(
      ll,
      () => UNA.huella,
      () => firma,
    );
    const a = puerto();
    const b = puerto();
    c.conectar(a.p);
    c.conectar(b.p);
    await a.mandar({ t: "clave/hola" });
    await b.mandar({ t: "clave/hola" });
    expect(a.recibido).toEqual([
      { t: "clave/estado", estado: { abierta: false }, firma: undefined },
    ]);
    firma = true;
    await a.mandar({ t: "clave/abrir", copia: UNA.copia, frase: FRASE });
    await hasta(() => ll.estado.abierta);
    // Las dos pestañas se enteran.
    for (const q of [a, b])
      expect(q.recibido.at(-1)).toEqual({
        t: "clave/estado",
        estado: { abierta: true, huella: UNA.huella },
        firma: true,
      });
    const todo = JSON.stringify([...a.recibido, ...b.recibido]);
    expect(todo).not.toContain(FRASE);
    // Lo cifrado de la copia (su cabecera, con la huella, es pública).
    const cifrado = Object.values(JSON.parse(UNA.copia) as Record<string, unknown>)
      .filter((v): v is string => typeof v === "string")
      .sort((x, y) => y.length - x.length)[0];
    expect(cifrado?.length).toBeGreaterThan(40);
    expect(todo).not.toContain(cifrado?.slice(0, 40));
    expect(todo).not.toContain(UNA.publica);
    // Olvidar desde cualquiera.
    await b.mandar({ t: "clave/olvidar" });
    expect(ll.estado).toEqual({ abierta: false, motivo: "pedido" });
    expect(a.recibido.at(-1)).toMatchObject({ estado: { abierta: false, motivo: "pedido" } });
  });

  it("los errores, en texto (sin la frase); una copia vacía, enorme o sin frase, ni se intenta", async () => {
    const { ll, instancias } = montar();
    const c = new ControlClave(
      ll,
      () => UNA.huella,
      () => true,
    );
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "clave/abrir", copia: UNA.copia, frase: "no es la frase de esta copia" });
    const e = a.recibido.at(-1);
    expect(e?.t).toBe("clave/error");
    expect(JSON.stringify(e)).not.toContain("no es la frase");
    const n = instancias.length;
    for (const m of [
      { t: "clave/abrir", copia: "", frase: FRASE },
      { t: "clave/abrir", copia: "x".repeat(MAX_COPIA + 1), frase: FRASE },
      { t: "clave/abrir", copia: UNA.copia, frase: "" },
      { t: "clave/abrir", copia: 1, frase: FRASE },
    ]) {
      await a.mandar(m);
      expect(a.recibido.at(-1)?.t).toBe("clave/error");
    }
    expect(instancias.length).toBe(n);
    // La de otra cuenta, con su mensaje: empieza igual y dice la huella de la copia.
    await a.mandar({ t: "clave/abrir", copia: OTRA.copia, frase: FRASE });
    const otra = a.recibido.find(
      (m): m is { t: "clave/error"; mensaje: string } =>
        m.t === "clave/error" && m.mensaje.startsWith(MENSAJE_OTRA_CUENTA),
    );
    expect(otra?.mensaje).toContain(huellaCorta(OTRA.huella));
    expect(ll.estado.abierta).toBe(false);
  });

  it("no hay mensaje para firmar: lo que no es «clave/hola», «abrir» u «olvidar» no hace nada", async () => {
    const { ll } = montar();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    const c = new ControlClave(
      ll,
      () => UNA.huella,
      () => true,
    );
    const a = puerto();
    c.conectar(a.p);
    for (const t of ["clave/firmar", "clave/sign", "clave/clave", "firmar"])
      await a.mandar({ t, bytes: "AAAA" });
    expect(a.recibido).toEqual([]);
  });
});

async function hasta(cond: () => boolean, ms = 3000): Promise<void> {
  const fin = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fin) throw new Error("no llegó a tiempo");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("ControlClave: la copia recordada en este dispositivo (ADR-0017, enmienda del 2026-11-28)", () => {
  function puerto() {
    const recibido: DeClave[] = [];
    let oyente: ((e: MessageEvent) => void) | undefined;
    const p: PuertoSesion = {
      postMessage: (m) => recibido.push(m as DeClave),
      addEventListener: (_t, f) => {
        oyente = f;
      },
    };
    const mandar = (m: unknown) => {
      oyente?.({ data: m } as MessageEvent);
    };
    return { p, recibido, mandar };
  }
  const ultimoEstado = (r: DeClave[]) =>
    r.filter((m): m is Extract<DeClave, { t: "clave/estado" }> => m.t === "clave/estado").at(-1);
  const errores = (r: DeClave[]) =>
    r.filter((m): m is Extract<DeClave, { t: "clave/error" }> => m.t === "clave/error");

  function montarConCopias(cuenta: () => string | undefined) {
    const { ll } = montar();
    const almacen = almacenEnMemoria();
    const c = new ControlClave(
      ll,
      () => UNA.huella,
      () => true,
      { almacen, cuenta },
    );
    const a = puerto();
    c.conectar(a.p);
    a.mandar({ t: "clave/hola" });
    return { ll, almacen, a };
  }

  it("al abrir con «recordar», se guarda la copia tal cual (ni la frase ni nada más) para la cuenta, y se dice", async () => {
    const { ll, almacen, a } = montarConCopias(() => "emisor\u0000ana");
    await hasta(() => ultimoEstado(a.recibido)?.recordada === false);
    a.mandar({ t: "clave/abrir", copia: UNA.copia, frase: FRASE, recordar: true });
    await hasta(() => ultimoEstado(a.recibido)?.recordada === true, 10_000);
    expect(ll.estado.abierta).toBe(true);
    expect([...almacen.datos.entries()]).toEqual([
      ["emisor\u0000ana", { huella: UNA.huella, copia: UNA.copia }],
    ]);
    expect(JSON.stringify([...almacen.datos.values()]).includes(FRASE)).toBe(false);
  });

  it("sin «recordar», con una frase que no es o con algo que no es una copia, no se guarda nada", async () => {
    const { almacen, a } = montarConCopias(() => "emisor\u0000ana");
    a.mandar({
      t: "clave/abrir",
      copia: UNA.copia,
      frase: "no es la frase de esta copia",
      recordar: true,
    });
    await hasta(() => errores(a.recibido).length === 1, 10_000);
    a.mandar({ t: "clave/recordar", copia: "-----BEGIN PGP " + "PRIVATE " + "KEY BLOCK-----" });
    a.mandar({ t: "clave/abrir", copia: UNA.copia, frase: FRASE });
    await hasta(() => ultimoEstado(a.recibido)?.estado.abierta === true, 10_000);
    await new Promise((r) => setTimeout(r, 50));
    expect(almacen.datos.size).toBe(0);
  });

  it("otro día: se abre con la frase sola; otra cuenta en el mismo navegador no la ve; olvidarla la borra", async () => {
    let cuenta = "emisor\u0000ana";
    const { ll, almacen, a } = montarConCopias(() => cuenta);
    await almacen.guardar("emisor\u0000ana", { huella: UNA.huella, copia: UNA.copia });
    a.mandar({ t: "clave/abrir-recordada", frase: FRASE });
    await hasta(() => ll.estado.abierta, 10_000);
    ll.olvidar("pedido");
    // Otra cuenta: no hay copia para ella, y se dice.
    cuenta = "emisor\u0000carla";
    a.mandar({ t: "clave/abrir-recordada", frase: FRASE });
    await hasta(() => errores(a.recibido).length === 1);
    expect(errores(a.recibido)[0]?.mensaje).toBe(TEXTOS_CLAVE.sinRecordada);
    expect(ll.estado.abierta).toBe(false);
    // Olvidar la copia (la de la cuenta de ahora).
    cuenta = "emisor\u0000ana";
    a.mandar({ t: "clave/olvidar-copia" });
    await hasta(() => almacen.datos.size === 0);
    await hasta(() => ultimoEstado(a.recibido)?.recordada === false);
  });

  it("otra página no puede cambiar la copia recordada por la de otra clave: solo la de la vinculada", async () => {
    const { almacen, a } = montarConCopias(() => "emisor\u0000ana");
    a.mandar({ t: "clave/recordar", copia: OTRA.copia });
    await hasta(() => errores(a.recibido).length === 1);
    expect(errores(a.recibido)[0]?.mensaje).toBe(TEXTOS_CLAVE.noEsLaVinculada);
    expect(almacen.datos.size).toBe(0);
    a.mandar({ t: "clave/recordar", copia: UNA.copia });
    await hasta(() => almacen.datos.size === 1);
  });

  it("sin sesión (sin cuenta), nada se lee ni se guarda", async () => {
    const { almacen, a } = montarConCopias(() => undefined);
    a.mandar({ t: "clave/recordar", copia: UNA.copia });
    a.mandar({ t: "clave/abrir-recordada", frase: FRASE });
    await hasta(() => errores(a.recibido).length === 1);
    expect(almacen.datos.size).toBe(0);
  });
});
