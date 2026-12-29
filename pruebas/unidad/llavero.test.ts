// SPDX-License-Identifier: GPL-3.0-or-later
// La clave para editar en el SharedWorker (src/editor/llavero.ts; ADR-0017, enmiendas del 2026-11-21 y
// del 2026-12-04), con el mae-crypto de verdad (vendor/mae-crypto): solo se queda la de la cuenta de la
// sesión; firma lo que verifica el demonio; se abre sola de la clave guardada en este dispositivo (solo
// la del principal); se olvida (forget y dispose) en cada salida, a los 15 minutos sin editar y a las
// 12 horas, y se vuelve a abrir sola en la edición siguiente; y a quien escucha solo le llega si está
// abierta y su huella.
import { huellaCorta, TEXTOS_CLAVE } from "../../src/editor/textos-clave.ts";
import {
  almacenEnMemoria,
  type AlmacenClaves,
  dispositivoDelLlavero,
  envolver,
} from "../../src/editor/clave-dispositivo.ts";
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { instantiate, type MaeCrypto } from "mae-crypto";
import {
  INACTIVIDAD_MS,
  Llavero,
  MENSAJE_OTRA_CUENTA,
  TOTAL_MS,
  type CriptoDeFirma,
  type DispositivoDelLlavero,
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
function montar(
  op: {
    dispositivo?: DispositivoDelLlavero;
    principal?: () => string | undefined;
  } = {},
) {
  const r = reloj();
  const instancias: { m: MaeCrypto; forget: number; dispose: number }[] = [];
  const ll = new Llavero({
    ...op,
    cargar: () => {
      const m = instantiate(WASM);
      const i = { m, forget: 0, dispose: 0 };
      instancias.push(i);
      const c: CriptoDeFirma = {
        backupOpen: (q) => m.backupOpen(q),
        importSeed: (q) => m.importSeed(q),
        exportSeed: (k) => m.exportSeed(k),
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
      estado: { abierta: true, huella: UNA.huella },
      guardada: false,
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
      { t: "clave/estado", estado: { abierta: false }, firma: undefined, vinculada: UNA.huella },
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
        vinculada: UNA.huella,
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
    // Ya no hay «olvidar» desde una pestaña: con la clave en el dispositivo, se volvería a abrir sola
    // (se olvida al borrarla de este navegador, en la página de la clave).
    await b.mandar({ t: "clave/olvidar" });
    expect(ll.estado.abierta).toBe(true);
  });

  it("siCambiaPrincipal: si la sesión vuelve con otra huella, lo dice a todas las pestañas; si es la misma, nada", async () => {
    // Con la clave sin abrir nada más cambia: sin esto, una pestaña seguía con la huella de antes y el
    // «tú» del historial caía en las versiones de otro.
    const { ll } = montar();
    let principal: string | undefined = UNA.huella;
    const c = new ControlClave(
      ll,
      () => principal,
      () => true,
    );
    const a = puerto();
    const b = puerto();
    c.conectar(a.p);
    c.conectar(b.p);
    await a.mandar({ t: "clave/hola" });
    await b.mandar({ t: "clave/hola" });
    const antes = [a.recibido.length, b.recibido.length];
    c.siCambiaPrincipal();
    expect([a.recibido.length, b.recibido.length]).toEqual(antes);
    principal = `SHA256:${"B".repeat(43)}`;
    c.siCambiaPrincipal();
    for (const q of [a, b]) {
      const e = q.recibido.at(-1);
      expect(e?.t === "clave/estado" ? e.vinculada : undefined).toBe(principal);
    }
    const despues = [a.recibido.length, b.recibido.length];
    c.siCambiaPrincipal();
    expect([a.recibido.length, b.recibido.length]).toEqual(despues);
    principal = undefined;
    c.siCambiaPrincipal();
    const e = a.recibido.at(-1);
    expect(e?.t === "clave/estado" && !("vinculada" in e)).toBe(true);
  });

  it("la misma conexión vuelve con otra identidad (el proveedor termina sin guardarla): no se dice ninguna huella", async () => {
    // El proveedor niega la otra identidad antes de guardar su
    // huella, que sigue siendo la de antes; sin el hello, las pestañas seguían con la de antes.
    const { ll } = montar();
    const vieja = UNA.huella;
    const nueva = `SHA256:${"C".repeat(43)}`;
    const c = new ControlClave(
      ll,
      () => vieja,
      () => true,
    );
    const a = puerto();
    c.conectar(a.p);
    c.principalDelHello(vieja);
    await a.mandar({ t: "clave/hola" });
    const e0 = a.recibido.at(-1);
    expect(e0?.t === "clave/estado" ? e0.vinculada : undefined).toBe(vieja);
    c.principalDelHello(nueva);
    c.siCambiaPrincipal();
    const e1 = a.recibido.at(-1);
    expect(e1?.t === "clave/estado" && !("vinculada" in e1)).toBe(true);
    expect(JSON.stringify(a.recibido.slice(1))).not.toContain(vieja.slice(7, 20));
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

  it("no hay mensaje para firmar: lo que no es de los suyos no hace nada", async () => {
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

const CUENTA = "https://idp.example\u0000ana";

/** Guarda en `almacen`, envuelta para `cuenta`, la clave de la copia `c` (como la página de la clave). */
async function guardarEn(
  almacen: AlmacenClaves,
  c: { copia: string; huella: string },
  cuenta = CUENTA,
): Promise<void> {
  const m = instantiate(WASM);
  const k = m.backupOpen({ envelope: c.copia, passphrase: FRASE });
  const semilla = Uint8Array.from(Buffer.from(m.exportSeed(k.key), "base64"));
  m.dispose();
  await almacen.guardar({ ...(await envolver(c.huella, semilla)), cuenta });
  semilla.fill(0);
}

/** El dispositivo de verdad sobre `almacen`, guardando las semillas que da (para ver que se ponen a cero). */
function dispositivoQueMira(
  almacen: AlmacenClaves,
  cuenta: () => string | undefined = () => CUENTA,
) {
  const d = dispositivoDelLlavero(almacen, cuenta);
  const dadas: Uint8Array[] = [];
  const pedidas: string[] = [];
  const dispositivo: DispositivoDelLlavero = {
    abrir: async (h) => {
      pedidas.push(h);
      const s = await d.abrir(h);
      if (s !== undefined) dadas.push(s);
      return s;
    },
    guardar: (h, c, s) => d.guardar(h, c, s),
  };
  return { dispositivo, dadas, pedidas };
}

const esperar = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe("Llavero: la clave de este dispositivo (ADR-0017, enmienda del 2026-12-04)", () => {
  it("con el registro del principal, la primera firma la abre sola (sin preguntar nada) y la semilla queda a cero", async () => {
    const almacen = almacenEnMemoria();
    await guardarEn(almacen, UNA);
    const { dispositivo, dadas } = dispositivoQueMira(almacen);
    const { ll, estados } = montar({ dispositivo, principal: () => UNA.huella });
    // Sin abrir: lo que se iba a firmar espera, y se pide abrirla.
    expect(ll.firmar(OP)).toBeNull();
    await hasta(() => ll.estado.abierta);
    expect(estados).toEqual([{ abierta: true, huella: UNA.huella }]);
    expect(ll.firmar(OP)?.author).toBe(UNA.huella);
    // La semilla que dio el dispositivo, a cero en cuanto se importó.
    expect(dadas).toHaveLength(1);
    expect(dadas[0]?.every((b) => b === 0)).toBe(true);
  });

  it("un registro de otra huella nunca se usa: ni se pide, ni se carga mae-crypto", async () => {
    const almacen = almacenEnMemoria();
    await guardarEn(almacen, UNA);
    const { dispositivo, pedidas } = dispositivoQueMira(almacen);
    const { ll, instancias } = montar({ dispositivo, principal: () => OTRA.huella });
    expect(ll.firmar(OP)).toBeNull();
    await esperar();
    expect(pedidas).toEqual([OTRA.huella]);
    expect(ll.estado.abierta).toBe(false);
    expect(instancias).toHaveLength(0);
    // Sin principal (aún no hay session/hello), ni se mira.
    const sin = montar({ dispositivo, principal: () => undefined });
    expect(sin.ll.firmar(OP)).toBeNull();
    await esperar();
    expect(pedidas).toEqual([OTRA.huella]);
  });

  it("si el dispositivo da la semilla de otra clave, no se queda: forget y dispose, y la semilla a cero", async () => {
    const almacen = almacenEnMemoria();
    await guardarEn(almacen, UNA);
    const real = dispositivoDelLlavero(almacen, () => CUENTA);
    const dadas: Uint8Array[] = [];
    // Un almacén que miente: a la huella de OTRA le da la semilla de UNA.
    const mentiroso: DispositivoDelLlavero = {
      abrir: async () => {
        const s = await real.abrir(UNA.huella);
        if (s !== undefined) dadas.push(s);
        return s;
      },
      guardar: () => Promise.resolve(),
    };
    const { ll, instancias } = montar({ dispositivo: mentiroso, principal: () => OTRA.huella });
    expect(ll.firmar(OP)).toBeNull();
    await hasta(() => instancias[0]?.dispose === 1);
    expect(ll.estado.abierta).toBe(false);
    expect(ll.firmar(OP)).toBeNull();
    expect(instancias[0]).toMatchObject({ forget: 1, dispose: 1 });
    expect(dadas[0]?.every((b) => b === 0)).toBe(true);
  });

  it("15 minutos sin editar la olvidan de la memoria; la edición siguiente la vuelve a abrir sola", async () => {
    const almacen = almacenEnMemoria();
    await guardarEn(almacen, UNA);
    const { dispositivo } = dispositivoQueMira(almacen);
    const { ll, r, instancias } = montar({ dispositivo, principal: () => UNA.huella });
    ll.firmar(OP);
    await hasta(() => ll.estado.abierta);
    r.avanzar(INACTIVIDAD_MS);
    expect(ll.estado).toEqual({ abierta: false, motivo: "inactividad" });
    expect(instancias[0]).toMatchObject({ forget: 1, dispose: 1 });
    expect(ll.firmar(OP)).toBeNull();
    await hasta(() => ll.estado.abierta);
    expect(ll.firmar(OP)?.author).toBe(UNA.huella);
    expect(instancias).toHaveLength(2);
    // Y a las 12 horas, igual: se olvida y se vuelve a abrir.
    for (let t = 0; t < TOTAL_MS; t += 10 * 60_000) {
      r.avanzar(10 * 60_000);
      ll.actividad();
    }
    expect(ll.estado.abierta).toBe(false);
    ll.firmar(OP);
    await hasta(() => ll.estado.abierta);
  });

  it("borrado el registro, la clave abierta se olvida y la edición siguiente pide crear o abrir una", async () => {
    const almacen = almacenEnMemoria();
    await guardarEn(almacen, UNA);
    const { dispositivo } = dispositivoQueMira(almacen);
    const { ll, instancias } = montar({ dispositivo, principal: () => UNA.huella });
    ll.firmar(OP);
    await hasta(() => ll.estado.abierta);
    await almacen.borrar(UNA.huella);
    ll.borrada(UNA.huella);
    expect(ll.estado).toEqual({ abierta: false, motivo: "borrada" });
    expect(ll.firmar(OP)).toBeNull();
    await esperar();
    expect(ll.estado.abierta).toBe(false);
    expect(ll.firmar(OP)).toBeNull();
    expect(instancias).toHaveLength(1);
  });

  it("un registro alterado no se usa: se dice (ilegible) y no se reintenta en cada edición", async () => {
    const almacen = almacenEnMemoria();
    await guardarEn(almacen, UNA);
    const r0 = almacen.datos.get(UNA.huella);
    if (r0 === undefined) throw new Error("sin registro");
    r0.cifrado[3] = (r0.cifrado[3] ?? 0) ^ 0x40;
    const { dispositivo, pedidas } = dispositivoQueMira(almacen);
    const { ll, instancias } = montar({ dispositivo, principal: () => UNA.huella });
    expect(ll.firmar(OP)).toBeNull();
    await hasta(() => !ll.estado.abierta && "motivo" in ll.estado);
    expect(ll.estado).toEqual({ abierta: false, motivo: "ilegible" });
    expect(ll.firmar(OP)).toBeNull();
    await esperar();
    expect(pedidas).toHaveLength(1);
    expect(instancias).toHaveLength(0);
  });

  it("el registro de otra cuenta del mismo navegador no se abre, aunque sea de la huella del principal", async () => {
    const almacen = almacenEnMemoria();
    await guardarEn(almacen, UNA, "https://idp.example\u0000carla");
    expect(await dispositivoDelLlavero(almacen, () => CUENTA).abrir(UNA.huella)).toBeUndefined();
    // Sin cuenta de sesión, tampoco.
    expect(await dispositivoDelLlavero(almacen, () => undefined).abrir(UNA.huella)).toBeUndefined();
    // La suya, sí.
    expect(
      await dispositivoDelLlavero(almacen, () => "https://idp.example\u0000carla").abrir(
        UNA.huella,
      ),
    ).toBeDefined();
  });

  it("una semilla que mae-crypto no importa se dice (ilegible) y no se reintenta en cada edición", async () => {
    const pedidas: string[] = [];
    const dispositivo: DispositivoDelLlavero = {
      abrir: (h) => {
        pedidas.push(h);
        // Cinco bytes: ninguna semilla Ed25519; importSeed la rechaza.
        return Promise.resolve(new Uint8Array(5));
      },
      guardar: () => Promise.resolve(),
    };
    const { ll } = montar({ dispositivo, principal: () => UNA.huella });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(ll.firmar(OP)).toBeNull();
      await hasta(() => !ll.estado.abierta && "motivo" in ll.estado);
      expect(ll.estado).toEqual({ abierta: false, motivo: "ilegible" });
      expect(ll.firmar(OP)).toBeNull();
      expect(ll.firmar(OP)).toBeNull();
      await esperar();
      expect(pedidas).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });

  it("olvidar mientras se abre del dispositivo la anula: no queda nada abierto", async () => {
    const almacen = almacenEnMemoria();
    await guardarEn(almacen, UNA);
    const { dispositivo } = dispositivoQueMira(almacen);
    const { ll } = montar({ dispositivo, principal: () => UNA.huella });
    const abriendo = ll.abrirDelDispositivo();
    ll.olvidar("sesion");
    await abriendo;
    expect(ll.estado.abierta).toBe(false);
  });

  it("abrir con la copia la guarda envuelta para la cuenta (ni la copia ni la frase), y otro día se abre sola", async () => {
    const almacen = almacenEnMemoria();
    const { dispositivo } = dispositivoQueMira(almacen);
    const { ll } = montar({ dispositivo, principal: () => UNA.huella });
    expect(await ll.abrir(UNA.copia, FRASE, () => UNA.huella, CUENTA)).toEqual({
      estado: { abierta: true, huella: UNA.huella },
      guardada: true,
    });
    const r0 = almacen.datos.get(UNA.huella);
    expect(r0?.cuenta).toBe(CUENTA);
    expect(Object.keys(r0 ?? {}).sort()).toEqual(
      ["cifrado", "cuenta", "envoltura", "huella", "iv", "v"].sort(),
    );
    // Otro día (otro llavero, sin la frase): se abre sola.
    const otro = montar({ dispositivo, principal: () => UNA.huella });
    otro.ll.firmar(OP);
    await hasta(() => otro.ll.estado.abierta);
    // Con la sesión cambiada de cuenta mientras se abría, no se guarda (y se edita igual).
    const vacio = almacenEnMemoria();
    const cambiada = montar({
      dispositivo: dispositivoDelLlavero(vacio, () => "https://idp.example\u0000carla"),
    });
    expect((await cambiada.ll.abrir(UNA.copia, FRASE, () => UNA.huella, CUENTA)).guardada).toBe(
      false,
    );
    expect(vacio.datos.size).toBe(0);
  });
});

describe("ControlClave: la clave de este dispositivo, por el puerto", () => {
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
  const respuesta = (r: DeClave[], n: number) =>
    r.find(
      (m): m is Extract<DeClave, { t: "clave/hecho" | "clave/fallo" }> =>
        (m.t === "clave/hecho" || m.t === "clave/fallo") && m.n === n,
    );

  function montarConDispositivo(
    cuenta: () => string | undefined,
    principal: () => string | undefined = () => UNA.huella,
  ) {
    const almacen = almacenEnMemoria();
    const { ll } = montar({ dispositivo: dispositivoDelLlavero(almacen, cuenta), principal });
    let reconexiones = 0;
    const c = new ControlClave(
      ll,
      principal,
      () => true,
      { almacen, cuenta },
      () => {
        reconexiones++;
        return "si" as const;
      },
    );
    const a = puerto();
    c.conectar(a.p);
    a.mandar({ t: "clave/hola" });
    return { ll, almacen, a, reconexiones: () => reconexiones };
  }

  /** La clave envuelta de `c`, como la manda la página de la clave. */
  async function envuelta(c: { copia: string; huella: string }) {
    const m = instantiate(WASM);
    const k = m.backupOpen({ envelope: c.copia, passphrase: FRASE });
    const semilla = Uint8Array.from(Buffer.from(m.exportSeed(k.key), "base64"));
    m.dispose();
    const e = await envolver(c.huella, semilla);
    return { e, semilla };
  }

  it("guardar: solo una clave envuelta con su forma, de la vinculada, para la cuenta de la sesión", async () => {
    const { almacen, a, ll } = montarConDispositivo(() => CUENTA);
    await hasta(() => ultimoEstado(a.recibido)?.dispositivo !== undefined);
    const una = await envuelta(UNA);
    const otra = await envuelta(OTRA);
    const extraible = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, [
      "encrypt",
      "decrypt",
    ]);
    a.mandar({ t: "clave/guardar", n: 1, clave: otra.e });
    a.mandar({ t: "clave/guardar", n: 2, clave: { ...una.e, envoltura: extraible } });
    a.mandar({ t: "clave/guardar", n: 3, clave: { ...una.e, semilla: una.semilla } });
    await hasta(() => respuesta(a.recibido, 3) !== undefined);
    expect(respuesta(a.recibido, 1)).toEqual({
      t: "clave/fallo",
      n: 1,
      mensaje: TEXTOS_CLAVE.noEsLaVinculada,
    });
    expect(respuesta(a.recibido, 2)).toEqual({
      t: "clave/fallo",
      n: 2,
      mensaje: TEXTOS_CLAVE.noEsClaveEnvuelta,
    });
    // Un campo de más no entra en la base: solo los del registro.
    expect(respuesta(a.recibido, 3)).toEqual({ t: "clave/hecho", n: 3 });
    expect(Object.keys(almacen.datos.get(UNA.huella) ?? {}).sort()).toEqual(
      ["cifrado", "cuenta", "envoltura", "huella", "iv", "v"].sort(),
    );
    expect(almacen.datos.get(UNA.huella)?.cuenta).toBe(CUENTA);
    await hasta(() => ultimoEstado(a.recibido)?.dispositivo?.length === 1);
    expect(ultimoEstado(a.recibido)).toMatchObject({
      dispositivo: [UNA.huella],
      vinculada: UNA.huella,
    });
    // Guardada, la próxima firma la abre sola.
    ll.firmar(OP);
    await hasta(() => ll.estado.abierta);
  });

  it("sin la cuenta de la sesión, nada se guarda; sin vinculada (aún sin vincular), cualquiera de la cuenta", async () => {
    const sin = montarConDispositivo(() => undefined);
    const una = await envuelta(UNA);
    sin.a.mandar({ t: "clave/guardar", n: 1, clave: una.e });
    await hasta(() => respuesta(sin.a.recibido, 1) !== undefined);
    expect(respuesta(sin.a.recibido, 1)).toMatchObject({
      t: "clave/fallo",
      mensaje: TEXTOS_CLAVE.sinAlmacen,
    });
    expect(sin.almacen.datos.size).toBe(0);
    const nueva = montarConDispositivo(
      () => CUENTA,
      () => undefined,
    );
    nueva.a.mandar({ t: "clave/guardar", n: 1, clave: (await envuelta(OTRA)).e });
    await hasta(() => respuesta(nueva.a.recibido, 1)?.t === "clave/hecho");
    expect(nueva.almacen.datos.has(OTRA.huella)).toBe(true);
  });

  it("guardar no pisa la clave que otra cuenta guardó en este navegador con la misma huella", async () => {
    const usuario3 = "https://idp.example\u0000carla";
    // Aún sin vinculada (el camino normal al crearla): solo vale la comprobación de la cuenta.
    const { almacen, a } = montarConDispositivo(
      () => CUENTA,
      () => undefined,
    );
    await guardarEn(almacen, UNA, usuario3);
    const antes = almacen.datos.get(UNA.huella);
    a.mandar({ t: "clave/guardar", n: 1, clave: (await envuelta(UNA)).e });
    await hasta(() => respuesta(a.recibido, 1) !== undefined);
    expect(respuesta(a.recibido, 1)).toEqual({
      t: "clave/fallo",
      n: 1,
      mensaje: TEXTOS_CLAVE.deOtraCuenta,
    });
    expect(almacen.datos.get(UNA.huella)).toBe(antes);
    expect(almacen.datos.get(UNA.huella)?.cuenta).toBe(usuario3);
  });

  it("leer y borrar: solo las de la cuenta de la sesión; lo que se lee nunca es la semilla", async () => {
    let cuenta = "https://idp.example\u0000carla";
    const { almacen, a, ll } = montarConDispositivo(() => cuenta);
    await guardarEn(almacen, UNA, CUENTA);
    const { semilla } = await envuelta(UNA);
    a.mandar({ t: "clave/leer", n: 1, huella: UNA.huella });
    a.mandar({ t: "clave/borrar", n: 2, huella: UNA.huella });
    await hasta(() => respuesta(a.recibido, 2) !== undefined);
    expect(respuesta(a.recibido, 1)).toMatchObject({
      t: "clave/fallo",
      mensaje: TEXTOS_CLAVE.sinClaveAqui,
    });
    expect(respuesta(a.recibido, 2)?.t).toBe("clave/fallo");
    expect(almacen.datos.has(UNA.huella)).toBe(true);
    // La de la cuenta: se lee envuelta, sin la cuenta y sin la semilla en ninguna parte.
    cuenta = CUENTA;
    ll.firmar(OP);
    await hasta(() => ll.estado.abierta);
    a.mandar({ t: "clave/leer", n: 3, huella: UNA.huella });
    await hasta(() => respuesta(a.recibido, 3) !== undefined);
    const leida = respuesta(a.recibido, 3);
    expect(leida?.t).toBe("clave/hecho");
    const c = leida?.t === "clave/hecho" ? leida.clave : undefined;
    expect(Object.keys(c ?? {}).sort()).toEqual(
      ["cifrado", "envoltura", "huella", "iv", "v"].sort(),
    );
    const enClaro = Buffer.from(semilla);
    for (const m of a.recibido)
      for (const v of Object.values(m as object))
        if (v instanceof Uint8Array) expect(Buffer.from(v).includes(enClaro)).toBe(false);
    expect(JSON.stringify(a.recibido)).not.toContain(enClaro.toString("base64"));
    // Borrarla: fuera de la base, y la abierta, olvidada.
    a.mandar({ t: "clave/borrar", n: 4, huella: UNA.huella });
    await hasta(() => respuesta(a.recibido, 4) !== undefined);
    expect(respuesta(a.recibido, 4)).toEqual({ t: "clave/hecho", n: 4 });
    expect(almacen.datos.size).toBe(0);
    expect(ll.estado).toEqual({ abierta: false, motivo: "borrada" });
    await hasta(() => ultimoEstado(a.recibido)?.dispositivo?.length === 0);
    // La edición siguiente no la encuentra: hay que crearla o abrirla.
    expect(ll.firmar(OP)).toBeNull();
    await esperar();
    expect(ll.estado.abierta).toBe(false);
  });

  it("reconectar: la sesión con el demonio, otra vez (tras vincular, o al llegar el alta)", async () => {
    const { a, reconexiones } = montarConDispositivo(() => CUENTA);
    a.mandar({ t: "clave/reconectar" });
    await hasta(() => reconexiones() === 1);
    // Y dice cómo salió, a la pestaña que lo pidió (la página de la clave dice si no pudo).
    await hasta(() =>
      a.recibido.some(
        (m) =>
          (m as { t?: string; resultado?: string }).t === "clave/reconexion" &&
          (m as { resultado?: string }).resultado === "si",
      ),
    );
  });

  it("al abrir con la copia, se guarda envuelta para la cuenta; si no se pudo, se dice", async () => {
    const { a, almacen, ll } = montarConDispositivo(() => CUENTA);
    a.mandar({ t: "clave/abrir", copia: UNA.copia, frase: FRASE });
    await hasta(() => ll.estado.abierta, 10_000);
    await hasta(() => almacen.datos.has(UNA.huella));
    expect(JSON.stringify([...almacen.datos.values()])).not.toContain(FRASE);
    // Sin almacén donde guardarla (sin la cuenta de la sesión): se abre igual, y se dice.
    const sin = montarConDispositivo(() => undefined);
    sin.a.mandar({ t: "clave/abrir", copia: UNA.copia, frase: FRASE });
    await hasta(() => sin.ll.estado.abierta, 10_000);
    await hasta(() =>
      sin.a.recibido.some((m) => m.t === "clave/error" && m.mensaje === TEXTOS_CLAVE.noSeGuardo),
    );
  });
});

describe("Llavero: una clave revocada (4410)", () => {
  it("se olvida la de la sesión revocada; la nueva, abierta después, sigue; sin huella, nada", async () => {
    const { ll, estados } = montar();
    await ll.abrir(UNA.copia, FRASE, () => UNA.huella);
    ll.revocada("SHA256:otra-la-vieja");
    ll.revocada(undefined);
    expect(ll.firmar(OP)).not.toBeNull();
    ll.revocada(UNA.huella);
    expect(ll.firmar(OP)).toBeNull();
    expect(estados.at(-1)).toMatchObject({ motivo: "sustituida" });
  });
});
