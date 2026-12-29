// SPDX-License-Identifier: GPL-3.0-or-later
// La vinculación en el SharedWorker (src/editor/sesion.ts; ADR-0017): el reto y la prueba van al
// demonio por el servidor (/_/identity/*, con la cookie y X-Mae-Web: 1, nunca con Authorization); con
// el reto, el SharedWorker dice el emisor, el sujeto y la audiencia de SU sesión (/_/yo), nunca los que
// trae el reto; una respuesta que no es un reto (la sonda de un demonio con la vinculación apagada) no
// lo es; las negativas llegan con su estado, su tipo y su campo, nunca con su texto. Y el lado de la
// pestaña (ClienteSesion).
// Nada se cuelga: el SharedWorker espera al demonio PLAZO_IDENTIDAD_MS, la pestaña al SharedWorker
// PLAZO_TRABAJADOR_MS, y la pestaña cancela (al olvidar la clave) o rechaza si el SharedWorker cae. Y
// en todo eso nadie toca los almacenes del navegador.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Estado } from "../../src/editor/oidc.ts";
import {
  leerReto,
  leerVinculacion,
  ClienteSesion,
  ControlSesion,
  type DeSesion,
  ErrorDelDemonio,
  type PedirConsulta,
  pedirIdentidad,
  PLAZO_IDENTIDAD_MS,
  PLAZO_TRABAJADOR_MS,
  type PuertoSesion,
  RUTA_DESVINCULAR_SERVIDOR,
  RUTA_MI_VINCULACION_SERVIDOR,
  RUTA_RETO_SERVIDOR,
  RUTA_VINCULAR_SERVIDOR,
  leerDesvinculacion,
  leerMiVinculacion,
  type SesionDelTrabajador,
  SinRespuesta,
} from "../../src/editor/sesion.ts";
import { espiarAlmacenes } from "../comun/espia-almacenes.ts";
import { DemonioDeVinculacion, textoDeReto } from "../comun/vinculacion-falsa.ts";

/** Un texto libre del demonio que no tiene que llegar a la pestaña. */
const SECRETO = "texto-libre-del-demonio-que-no-sale";
const ISS = "https://idp.example/application/o/mae-web/";
const SUB = "sujeto-de-la-sesion";
const AUD = "https://mae.example:9475";
const HUELLA = "SHA256:" + "A".repeat(42) + "E";

/** Una sesión del servidor de mentira, dentro: sin token, con el emisor y la audiencia de /_/yo. */
function sesionDentro(sub = SUB): SesionDelTrabajador {
  const estado: Estado = { estado: "dentro", quien: { sub, grupos: [] } };
  return {
    get estado() {
      return estado;
    },
    get emisor() {
      return ISS;
    },
    get audiencia() {
      return AUD;
    },
    alCambiar: () => undefined,
    iniciar: () => Promise.resolve("https://mae-web.example/_/entrar"),
    salir: () => Promise.resolve(),
  };
}

/** Lo que lleva toda petición al demonio: por el servidor, con la cookie; nunca un token. */
function porElServidor(init: Parameters<PedirConsulta>[1] | undefined): void {
  expect(init?.headers).toEqual({ "X-Mae-Web": "1", "Content-Type": "application/json" });
  expect(init?.headers).not.toHaveProperty("Authorization");
  expect(init?.credentials).toBe("same-origin");
  expect(init?.redirect).toBe("error");
  expect(init?.cache).toBe("no-store");
}

function puerto() {
  const recibido: DeSesion[] = [];
  let oyente: ((e: MessageEvent) => void) | undefined;
  const p: PuertoSesion = {
    postMessage: (m) => recibido.push(m as DeSesion),
    addEventListener: (_t, f) => {
      oyente = f;
    },
  };
  const mandar = async (m: unknown) => {
    oyente?.({ data: m } as MessageEvent);
    await new Promise((r) => setTimeout(r, 5));
  };
  return { p, recibido, mandar };
}

const respuesta = (estado: number, cuerpo: unknown) =>
  Promise.resolve({ status: estado, text: () => Promise.resolve(JSON.stringify(cuerpo)) });

interface Pedida {
  url: string;
  init: Parameters<PedirConsulta>[1];
}

describe("la vinculación en el SharedWorker (ControlSesion)", () => {
  it("el reto: POST /_/identity/challenge con la huella, por el servidor sin token; a la pestaña, el texto, su id, y el emisor, el sujeto y la audiencia de la sesión aunque el reto diga otros", async () => {
    const d = new DemonioDeVinculacion(
      "https://otro-idp.example/",
      "otra-persona",
      "https://otro-demonio.example",
    );
    const pedidas: Pedida[] = [];
    const c = new ControlSesion(sesionDentro(), "https://mae-web.example", (url, init) => {
      pedidas.push({ url, init });
      const cuerpo = JSON.parse(init.body) as { fingerprint: string };
      return respuesta(200, d.reto(cuerpo.fingerprint));
    });
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/reto", n: 7, huella: HUELLA });
    expect(pedidas.map((p) => p.url)).toEqual([`https://mae-web.example${RUTA_RETO_SERVIDOR}`]);
    porElServidor(pedidas[0]?.init);
    expect(JSON.parse(pedidas[0]?.init.body ?? "")).toEqual({ fingerprint: HUELLA });
    expect(a.recibido).toHaveLength(1);
    const r = a.recibido[0] as Extract<DeSesion, { t: "sesion/reto" }>;
    expect([r.t, r.n, r.iss, r.sub, r.aud]).toEqual(["sesion/reto", 7, ISS, SUB, AUD]);
    const texto = JSON.parse(r.reto) as Record<string, unknown>;
    // El reto llega tal cual (es lo que se firma); lo que dice de la cuenta no es lo que se dice.
    expect([texto["iss"], texto["sub"], texto["aud"]]).toEqual([
      "https://otro-idp.example/",
      "otra-persona",
      "https://otro-demonio.example",
    ]);
    expect(r.id).toBe(texto["nonce"]);
  });

  it("la prueba: POST /_/identity/bind con los tres campos, por el servidor sin token; a la pestaña, principal, kind y bound_by", async () => {
    const pedidas: Pedida[] = [];
    const c = new ControlSesion(sesionDentro(), "https://mae-web.example", (url, init) => {
      pedidas.push({ url, init });
      return respuesta(200, { principal: HUELLA, kind: "agent", bound_by: "proof" });
    });
    const a = puerto();
    c.conectar(a.p);
    const cuerpo = { challenge_id: "id-del-reto", public_key: "QUJD", signature: "REVG" };
    await a.mandar({ t: "sesion/vincular", n: 3, cuerpo: { ...cuerpo, de_mas: "x" } });
    expect(pedidas.map((p) => p.url)).toEqual([`https://mae-web.example${RUTA_VINCULAR_SERVIDOR}`]);
    porElServidor(pedidas[0]?.init);
    expect(JSON.parse(pedidas[0]?.init.body ?? "")).toEqual(cuerpo);
    expect(a.recibido).toEqual([
      { t: "sesion/vinculada", n: 3, principal: HUELLA, kind: "agent", bound_by: "proof" },
    ]);
  });

  it("una respuesta sin challenge_id (la sonda de un demonio sin la vinculación encendida) no es un reto", async () => {
    const c = new ControlSesion(sesionDentro(), "https://mae-web.example", () =>
      respuesta(200, { principal: "x", kind: "agent", resource: AUD }),
    );
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/reto", n: 1, huella: HUELLA });
    expect(a.recibido).toEqual([
      {
        t: "sesion/error",
        que: "reto",
        n: 1,
        mensaje: "/identity/challenge: 200 binding_unavailable",
        estado: 200,
        tipo: "binding_unavailable",
      },
    ]);
  });

  it("las negativas del demonio: el estado, el tipo y el campo; nunca error_description ni otro texto libre", async () => {
    for (const [estado, cuerpo, esperado] of [
      [
        409,
        {
          error: "conflict",
          kind: "binding_conflict",
          field: "subject",
          error_description: SECRETO,
        },
        { estado: 409, tipo: "binding_conflict", campo: "subject" },
      ],
      [
        403,
        { error: "access_denied", kind: "challenge_mismatch", error_description: SECRETO },
        { estado: 403, tipo: "challenge_mismatch" },
      ],
      [401, { error: "invalid_token" }, { estado: 401, tipo: "invalid_token" }],
      [403, { error: "x", kind: `no vale ${SECRETO}`, field: "Fuera!" }, { estado: 403 }],
      [502, "sin JSON", { estado: 502 }],
    ] as const) {
      const c = new ControlSesion(sesionDentro(), "https://mae-web.example", () =>
        respuesta(estado, cuerpo),
      );
      const a = puerto();
      c.conectar(a.p);
      await a.mandar({
        t: "sesion/vincular",
        n: 2,
        cuerpo: { challenge_id: "i", public_key: "QUJD", signature: "REVG" },
      });
      const m = a.recibido[0] as Extract<DeSesion, { t: "sesion/error" }>;
      expect(m).toMatchObject({ t: "sesion/error", que: "vincular", n: 2, ...esperado });
      expect(JSON.stringify(a.recibido)).not.toContain(SECRETO);
      // Un tipo o un campo que no son identificadores no se dicen.
      if (!("tipo" in esperado)) expect(m).not.toHaveProperty("tipo");
      if (!("campo" in esperado)) expect(m).not.toHaveProperty("campo");
    }
  });

  it("sin sesión, o con una huella o una prueba que no tienen su forma, no se pide nada", async () => {
    const pedidas: string[] = [];
    const fuera: SesionDelTrabajador = {
      estado: { estado: "fuera" },
      emisor: "",
      alCambiar: () => undefined,
      iniciar: () => Promise.resolve("https://mae-web.example/_/entrar"),
      salir: () => Promise.resolve(),
    };
    for (const [s, m] of [
      [fuera, { t: "sesion/reto", n: 1, huella: HUELLA }],
      [sesionDentro(), { t: "sesion/reto", n: 1, huella: "SHA256:corta" }],
      [sesionDentro(), { t: "sesion/vincular", n: 1, cuerpo: { challenge_id: "i" } }],
      [
        sesionDentro(),
        {
          t: "sesion/vincular",
          n: 1,
          cuerpo: { challenge_id: "i", public_key: "a b", signature: "c" },
        },
      ],
    ] as const) {
      const c = new ControlSesion(s, "https://mae-web.example", (url) => {
        pedidas.push(url);
        return respuesta(200, {});
      });
      const a = puerto();
      c.conectar(a.p);
      await a.mandar(m);
      expect(a.recibido[0]?.t).toBe("sesion/error");
    }
    expect(pedidas).toEqual([]);
  });

  it("pedirIdentidad: un 200 es su cuerpo; lo demás, ErrorDelDemonio con solo identificadores", async () => {
    await expect(
      pedirIdentidad("https://m.example/_/identity/bind", {}, () =>
        respuesta(409, { kind: "binding_conflict", field: "fingerprint" }),
      ),
    ).rejects.toMatchObject({
      name: "ErrorDelDemonio",
      message: "/identity/bind: 409 binding_conflict",
      campo: "fingerprint",
    });
    expect(new ErrorDelDemonio("/x", 500).message).toBe("/x: 500");
  });

  it("leerVinculacion: una huella, y kind y bound_by como identificadores; otra cosa, un error", () => {
    const bien = { principal: HUELLA, kind: "agent", bound_by: "proof" };
    expect(leerVinculacion(bien)).toEqual(bien);
    for (const mal of [
      { ...bien, principal: "SHA256:corta" },
      { ...bien, kind: "Agente con espacios" },
      { ...bien, bound_by: 1 },
      {},
    ]) {
      expect(() => leerVinculacion(mal)).toThrow(ErrorDelDemonio);
    }
  });

  it("las rutas son las del servidor (src/servicio/bff/pasarela.ts), no las de la pasarela de Vite", () => {
    expect(RUTA_RETO_SERVIDOR).toBe("/_/identity/challenge");
    expect(RUTA_VINCULAR_SERVIDOR).toBe("/_/identity/bind");
  });
});

describe("la vinculación en la pestaña (ClienteSesion)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("cada respuesta, a su petición (por n); una negativa del demonio, ErrorDelDemonio", async () => {
    // Lo de la ventana que usa ClienteSesion y Node no tiene.
    vi.stubGlobal("addEventListener", () => undefined);
    const mandados: { t: string; n?: number }[] = [];
    let oyente: ((e: MessageEvent) => void) | undefined;
    const c = new ClienteSesion({
      postMessage: (m) => mandados.push(m as { t: string; n?: number }),
      addEventListener: (_t, f) => {
        oyente = f;
      },
    });
    const llegar = (m: DeSesion) => oyente?.({ data: m } as MessageEvent);
    const r1 = c.reto(HUELLA);
    const r2 = c.reto(HUELLA);
    const v = c.vincular({ challenge_id: "i", public_key: "QUJD", signature: "REVG" });
    const [n1, n2, n3] = mandados.filter((m) => m.t !== "sesion/hola").map((m) => m.n ?? -1);
    const texto = textoDeReto({
      iss: ISS,
      sub: SUB,
      aud: AUD,
      fingerprint: HUELLA,
      nonce: "x",
      expires_at: 1,
    });
    llegar({ t: "sesion/reto", n: n2 ?? -1, reto: texto, id: "b", iss: ISS, sub: SUB });
    llegar({ t: "sesion/reto", n: n1 ?? -1, reto: texto, id: "a", iss: ISS, sub: SUB, aud: AUD });
    llegar({
      t: "sesion/error",
      que: "vincular",
      n: n3 ?? -1,
      mensaje: "/identity/bind: 409 binding_conflict",
      estado: 409,
      tipo: "binding_conflict",
      campo: "subject",
    });
    expect((await r1).id).toBe("a");
    // La audiencia de la sesión pasa a la pestaña si el SharedWorker la dio; si no, no se inventa.
    expect((await r1).aud).toBe(AUD);
    expect((await r2).id).toBe("b");
    expect(await r2).not.toHaveProperty("aud");
    const e = await v.then(
      () => undefined,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(ErrorDelDemonio);
    expect([(e as ErrorDelDemonio).tipo, (e as ErrorDelDemonio).campo]).toEqual([
      "binding_conflict",
      "subject",
    ]);
  });
});

/** Un ClienteSesion con un puerto de mentira: lo mandado, y cómo hacerle llegar una respuesta. */
function clienteDePrueba(op: { plazoMs?: number } = {}) {
  // Lo de la ventana que usa ClienteSesion y Node no tiene.
  vi.stubGlobal("addEventListener", () => undefined);
  const mandados: { t: string; n?: number }[] = [];
  let oyente: ((e: MessageEvent) => void) | undefined;
  const c = new ClienteSesion(
    {
      postMessage: (m) => mandados.push(m as { t: string; n?: number }),
      addEventListener: (_t, f) => {
        oyente = f;
      },
    },
    op,
  );
  const llegar = (m: DeSesion) => oyente?.({ data: m } as MessageEvent);
  return { c, mandados, llegar };
}

const rechazo = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => {
      throw new Error("no se rechazó");
    },
    (e: unknown) => e,
  );

/** El rechazo de `p`, o «colgada» si no llega en `ms` (de verdad): que un cuelgue sea una aserción. */
const rechazoATiempo = (p: Promise<unknown>, ms = 2_000): Promise<unknown> =>
  Promise.race([
    rechazo(p),
    new Promise((r) => {
      setTimeout(() => {
        r("colgada");
      }, ms);
    }),
  ]);

/** Si `p` ya acabó (tras dejar correr lo pendiente). */
async function acabo(p: Promise<unknown>): Promise<boolean> {
  let si = false;
  p.then(
    () => (si = true),
    () => (si = true),
  );
  for (let i = 0; i < 5; i++) await Promise.resolve();
  return si;
}

describe("nada se cuelga en la vinculación", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("los plazos: el del SharedWorker al demonio, menor que el de la pestaña al SharedWorker (el «no contestó» del demonio llega antes)", () => {
    expect(PLAZO_IDENTIDAD_MS).toBe(15_000);
    expect(PLAZO_TRABAJADOR_MS).toBe(30_000);
    expect(PLAZO_IDENTIDAD_MS).toBeLessThan(PLAZO_TRABAJADOR_MS);
  });

  it("pedirIdentidad: si el demonio no contesta, pasado el plazo se aborta la petición y se rechaza con SinRespuesta, la oiga quien pide o no", async () => {
    for (const oye of [true, false]) {
      let senal: AbortSignal | undefined;
      const e = await rechazoATiempo(
        pedirIdentidad(
          "https://m.example/_/identity/challenge",
          {},
          (_u, init) => {
            senal = init.signal;
            return new Promise((_ok, mal) => {
              if (oye) {
                init.signal?.addEventListener("abort", () => {
                  mal(new Error("abortada"));
                });
              }
            });
          },
          { plazoMs: 20 },
        ),
      );
      expect(e).toBeInstanceOf(SinRespuesta);
      expect(senal?.aborted).toBe(true);
    }
  });

  it("pedirIdentidad: la señal de quien pide la cancela (con su motivo) y aborta la petición", async () => {
    const corte = new AbortController();
    let senal: AbortSignal | undefined;
    const p = pedirIdentidad(
      "https://m.example/_/identity/bind",
      {},
      (_u, init) => {
        senal = init.signal;
        return new Promise(() => undefined);
      },
      { senal: corte.signal },
    );
    const motivo = new Error("olvidada");
    corte.abort(motivo);
    expect(await rechazoATiempo(p)).toBe(motivo);
    expect(senal?.aborted).toBe(true);
  });

  it("el SharedWorker con un demonio colgado contesta a la pestaña con SinRespuesta pasado PLAZO_IDENTIDAD_MS", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const c = new ControlSesion(
      sesionDentro(),
      "https://mae-web.example",
      () => new Promise(() => undefined),
    );
    const a = puerto();
    c.conectar(a.p);
    void a.mandar({ t: "sesion/reto", n: 4, huella: HUELLA });
    await vi.advanceTimersByTimeAsync(PLAZO_IDENTIDAD_MS - 1);
    expect(a.recibido).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(a.recibido).toMatchObject([
      { t: "sesion/error", que: "reto", n: 4, sinRespuesta: true },
    ]);
  });

  it("la pestaña: un SharedWorker que no contesta, pasado su plazo, SinRespuesta; lo que llegue después no hace nada", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { c, mandados, llegar } = clienteDePrueba();
    const r = rechazo(c.reto(HUELLA));
    await vi.advanceTimersByTimeAsync(PLAZO_TRABAJADOR_MS - 1);
    expect(await acabo(r)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await acabo(r)).toBe(true);
    expect(await r).toBeInstanceOf(SinRespuesta);
    const n = mandados.find((m) => m.t === "sesion/reto")?.n ?? -1;
    llegar({ t: "sesion/reto", n, reto: "x", id: "y", iss: ISS, sub: SUB });
  });

  it("la pestaña: cancelar (al olvidar la clave) rechaza en seguida con el motivo; un SharedWorker caído, todo lo pendiente con SinRespuesta", async () => {
    const { c } = clienteDePrueba({ plazoMs: 60_000 });
    const corte = new AbortController();
    const r = c.reto(HUELLA, corte.signal);
    const motivo = new Error("olvidada");
    corte.abort(motivo);
    expect(await rechazoATiempo(r)).toBe(motivo);
    const ya = new AbortController();
    ya.abort(motivo);
    expect(await rechazoATiempo(c.reto(HUELLA, ya.signal))).toBe(motivo);

    const r1 = c.reto(HUELLA);
    const r2 = c.vincular({ challenge_id: "i", public_key: "QUJD", signature: "REVG" });
    c.caido();
    expect(await rechazoATiempo(r1)).toBeInstanceOf(SinRespuesta);
    expect(await rechazoATiempo(r2)).toBeInstanceOf(SinRespuesta);
  });

  it("la negativa SinRespuesta del SharedWorker llega a la pestaña como SinRespuesta", async () => {
    const { c, mandados, llegar } = clienteDePrueba();
    const r = rechazo(c.reto(HUELLA));
    const n = mandados.find((m) => m.t === "sesion/reto")?.n ?? -1;
    llegar({ t: "sesion/error", que: "reto", n, mensaje: "sin respuesta", sinRespuesta: true });
    expect(await r).toBeInstanceOf(SinRespuesta);
  });
});

describe("nada en los almacenes del navegador (el SharedWorker y la pestaña)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("el reto y la vinculación, bien y mal, de punta a punta por ControlSesion y ClienteSesion: nadie toca localStorage, sessionStorage, IndexedDB, la caché ni las cookies", async () => {
    const espia = espiarAlmacenes();
    try {
      const d = new DemonioDeVinculacion(ISS, SUB, AUD);
      const control = new ControlSesion(sesionDentro(), "https://mae-web.example", (url, init) => {
        const cuerpo = JSON.parse(init.body) as Record<string, unknown>;
        if (url.endsWith(RUTA_RETO_SERVIDOR))
          return respuesta(200, d.reto(String(cuerpo["fingerprint"])));
        const r = d.vincular(cuerpo);
        return respuesta(r.estado, r.cuerpo);
      });
      const a = puerto();
      control.conectar(a.p);
      // La pestaña habla con el SharedWorker por un par de puertos de mentira.
      vi.stubGlobal("addEventListener", () => undefined);
      let alCliente: ((e: MessageEvent) => void) | undefined;
      const cliente = new ClienteSesion({
        postMessage: (m) => void a.mandar(m),
        addEventListener: (_t, f) => {
          alCliente = f;
        },
      });
      a.p.postMessage = (m) => alCliente?.({ data: m } as MessageEvent);
      const r = await cliente.reto(HUELLA);
      expect(leerReto({ challenge_id: r.id, challenge: r.reto, expires_in: 1 }).id).toBe(r.id);
      // Una prueba que el demonio no acepta (la firma no es de esa clave): una negativa.
      const e = await rechazo(
        cliente.vincular({ challenge_id: r.id, public_key: "QUJD", signature: "REVG" }),
      );
      expect(e).toBeInstanceOf(Error);
      expect(espia.tocados).toEqual([]);
    } finally {
      espia.restaurar();
    }
  });
});

describe("sustituir mi clave: leer la vinculación propia y quitarla (ADR-0017, enmienda del 2026-12-14)", () => {
  const OTRA = "SHA256:" + "B".repeat(42) + "E";
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("mi-vinculacion: POST /_/identity/binding con «{}», por el servidor; a la pestaña, solo la huella", async () => {
    const pedidas: Pedida[] = [];
    const c = new ControlSesion(sesionDentro(), "https://mae-web.example", (url, init) => {
      pedidas.push({ url, init });
      return respuesta(200, {
        fingerprint: HUELLA,
        bound_at: "2026-12-14T10:00:00Z",
        bound_by: SECRETO,
      });
    });
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/mi-vinculacion", n: 3 });
    expect(pedidas.map((p) => p.url)).toEqual([
      `https://mae-web.example${RUTA_MI_VINCULACION_SERVIDOR}`,
    ]);
    porElServidor(pedidas[0]?.init);
    expect(pedidas[0]?.init.body).toBe("{}");
    expect(a.recibido).toEqual([{ t: "sesion/mi-vinculacion", n: 3, huella: HUELLA }]);
    expect(JSON.stringify(a.recibido)).not.toContain(SECRETO);
  });

  it("desvincular: POST /_/identity/unbind con la huella; a la pestaña, la huella quitada", async () => {
    const pedidas: Pedida[] = [];
    const c = new ControlSesion(sesionDentro(), "https://mae-web.example", (url, init) => {
      pedidas.push({ url, init });
      return respuesta(200, { unbound: HUELLA, issuer: ISS, subject: SUB, revoked: true });
    });
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/desvincular", n: 4, huella: HUELLA });
    expect(pedidas.map((p) => p.url)).toEqual([
      `https://mae-web.example${RUTA_DESVINCULAR_SERVIDOR}`,
    ]);
    porElServidor(pedidas[0]?.init);
    expect(JSON.parse(pedidas[0]?.init.body ?? "")).toEqual({ fingerprint: HUELLA });
    expect(a.recibido).toEqual([{ t: "sesion/desvinculada", n: 4, huella: HUELLA }]);
  });

  it("desvincular algo que no es una huella: no se pregunta al demonio", async () => {
    const pedidas: Pedida[] = [];
    const c = new ControlSesion(sesionDentro(), "https://mae-web.example", (url, init) => {
      pedidas.push({ url, init });
      return respuesta(200, {});
    });
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/desvincular", n: 5, huella: "SHA256:corta" });
    expect(pedidas).toHaveLength(0);
    expect(a.recibido[0]).toMatchObject({ t: "sesion/error", que: "desvincular", n: 5 });
  });

  it("una negativa de paso (reauthentication_required, arriba en el cuerpo): con su kind, para «Confirmar que eres tú»", async () => {
    const c = new ControlSesion(sesionDentro(), "https://mae-web.example", () =>
      respuesta(403, {
        error: "access_denied",
        error_description: SECRETO,
        kind: "reauthentication_required",
        max_age: 120,
      }),
    );
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/desvincular", n: 6, huella: HUELLA });
    expect(a.recibido[0]).toMatchObject({
      t: "sesion/error",
      que: "desvincular",
      n: 6,
      estado: 403,
      tipo: "reauthentication_required",
    });
    expect(JSON.stringify(a.recibido)).not.toContain(SECRETO);
  });

  it("leerDesvinculacion: solo la huella pedida, y revocada", () => {
    expect(leerDesvinculacion({ unbound: HUELLA, revoked: true }, HUELLA)).toBe(HUELLA);
    for (const o of [
      { unbound: OTRA, revoked: true },
      { unbound: HUELLA, revoked: false },
      { unbound: HUELLA },
      { unbound: HUELLA, revoked: "true" },
      {},
    ]) {
      expect(() => leerDesvinculacion(o, HUELLA)).toThrow(ErrorDelDemonio);
    }
  });

  it("leerMiVinculacion: una huella de miembro, o no se lee", () => {
    expect(leerMiVinculacion({ fingerprint: HUELLA })).toBe(HUELLA);
    for (const o of [
      {},
      { fingerprint: "SHA256:corta" },
      { fingerprint: 1 },
      { principal: HUELLA },
    ]) {
      expect(() => leerMiVinculacion(o)).toThrow(ErrorDelDemonio);
    }
  });

  it("en la pestaña: miVinculacion y desvincular, cada respuesta a la suya; una negativa, ErrorDelDemonio", async () => {
    const { c, mandados, llegar } = clienteDePrueba();
    const m1 = c.miVinculacion();
    const d1 = c.desvincular(HUELLA);
    const d2 = c.desvincular(OTRA);
    const [n1, n2, n3] = mandados.filter((m) => m.t !== "sesion/hola").map((m) => m.n ?? -1);
    expect(mandados.filter((m) => m.t !== "sesion/hola").map((m) => m.t)).toEqual([
      "sesion/mi-vinculacion",
      "sesion/desvincular",
      "sesion/desvincular",
    ]);
    llegar({ t: "sesion/desvinculada", n: n2 ?? -1, huella: HUELLA });
    llegar({ t: "sesion/mi-vinculacion", n: n1 ?? -1, huella: OTRA });
    llegar({
      t: "sesion/error",
      que: "desvincular",
      n: n3 ?? -1,
      mensaje: "x",
      estado: 403,
      tipo: "mfa_required",
    });
    expect(await m1).toBe(OTRA);
    expect(await d1).toBe(HUELLA);
    const e = await rechazo(d2);
    expect(e).toBeInstanceOf(ErrorDelDemonio);
    expect((e as ErrorDelDemonio).tipo).toBe("mfa_required");
  });
});
