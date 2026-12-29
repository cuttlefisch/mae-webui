// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión del servidor en el SharedWorker del editor (src/editor/sesion-servidor.ts; ADR-0005,
// enmienda del 2026-11-21) y ControlSesion con ella (src/editor/sesion.ts): lo que se sabe de /_/yo, y
// que lo del demonio va por /_/ con la cookie, sin un token, con el emisor y el sujeto de la sesión en el
// reto. Y la configuración «servidor» (src/editor/identidad.ts).
import { describe, expect, it } from "vitest";
import { desdeEntorno, leerIdentidad } from "../../src/editor/identidad.ts";
import {
  ControlSesion,
  type DeSesion,
  type PedirConsulta,
  type PuertoSesion,
} from "../../src/editor/sesion.ts";
import { CORREO, TOPES } from "../../src/servicio/bff/configuracion.ts";
import {
  BUZON,
  ESPERA_ALTA_MIN,
  FirmaDelDemonio,
  firmaEfectiva,
  leerYo,
  MENSAJE_FUERA,
  MENSAJE_SIN_SERVIDOR,
  type PedirYo,
  SesionDelServidor,
  signsInKb,
} from "../../src/editor/sesion-servidor.ts";

const ORIGEN = "https://editor.example";
const YO = {
  iss: "https://idp.example/application/o/mae-web/",
  aud: "https://demonio.example:9475",
  sub: "persona-1",
  nombre: "Persona Uno",
  csrf: "c".repeat(43),
};
const HUELLA = `SHA256:${"A".repeat(43)}`;

/** Un servidor de mentira para /_/yo: contesta lo que diga `contestar` y apunta lo que le piden. */
function servidor(contestar: () => { status: number; cuerpo: string } | Error) {
  const pedidos: { url: string; init: Parameters<PedirYo>[1] }[] = [];
  const pedir: PedirYo = (url, init) => {
    pedidos.push({ url, init });
    const r = contestar();
    if (r instanceof Error) return Promise.reject(r);
    return Promise.resolve({ status: r.status, text: () => Promise.resolve(r.cuerpo) });
  };
  return { pedidos, sesion: new SesionDelServidor(ORIGEN, pedir) };
}
const dentro = () => ({ status: 200, cuerpo: JSON.stringify(YO) });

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

describe("SesionDelServidor", () => {
  it("GET /_/yo del mismo origen, con la cookie y la cabecera propia; dentro: quién es, el emisor y el token anti-CSRF", async () => {
    const { pedidos, sesion } = servidor(dentro);
    const cambios: unknown[] = [];
    sesion.alCambiar((e) => cambios.push(e));
    await sesion.refrescar();
    expect(pedidos).toEqual([
      {
        url: `${ORIGEN}/_/yo`,
        init: {
          method: "GET",
          headers: { "X-Mae-Web": "1" },
          cache: "no-store",
          credentials: "same-origin",
          redirect: "error",
        },
      },
    ]);
    const esperado = {
      estado: "dentro",
      quien: { sub: "persona-1", nombre: "Persona Uno", grupos: [] },
    };
    expect(sesion.estado).toEqual(esperado);
    expect(sesion.emisor).toBe(YO.iss);
    expect(sesion.csrf).toBe(YO.csrf);
    expect(sesion.audiencia).toBe(YO.aud);
    // Otra vez lo mismo: no se avisa.
    await sesion.refrescar();
    expect(cambios).toEqual([esperado]);
  });

  it("401: fuera, sin emisor ni token anti-CSRF; el servidor caído o una respuesta sin forma: error, igual", async () => {
    let r: { status: number; cuerpo: string } | Error = dentro();
    const { sesion } = servidor(() => r);
    for (const [otra, estado, mensaje] of [
      [{ status: 401, cuerpo: "" }, "fuera", MENSAJE_FUERA],
      [new TypeError("Failed to fetch"), "error", MENSAJE_SIN_SERVIDOR],
      [{ status: 502, cuerpo: JSON.stringify(YO) }, "error", MENSAJE_SIN_SERVIDOR],
      [
        { status: 200, cuerpo: JSON.stringify({ ...YO, csrf: "corto" }) },
        "error",
        MENSAJE_SIN_SERVIDOR,
      ],
    ] as const) {
      r = dentro();
      await sesion.refrescar();
      expect(sesion.csrf).toBe(YO.csrf);
      r = otra;
      await sesion.refrescar();
      expect(sesion.estado).toEqual({ estado, mensaje });
      expect(sesion.csrf).toBeUndefined();
      expect(sesion.emisor).toBe("");
    }
  });

  it("varias pestañas que saludan a la vez: una sola petición", async () => {
    const { pedidos, sesion } = servidor(dentro);
    await Promise.all([sesion.refrescar(), sesion.refrescar(), sesion.refrescar()]);
    expect(pedidos).toHaveLength(1);
    await sesion.refrescar();
    expect(pedidos).toHaveLength(2);
  });

  it("el estado de dentro lleva la espera del alta y el buzón, si /_/yo los dice (para la página de la clave)", async () => {
    const { sesion } = servidor(() => ({
      status: 200,
      cuerpo: JSON.stringify({
        ...YO,
        esperaAltaMin: 20,
        contactoAcceso: "acceso@empresa.example",
      }),
    }));
    await sesion.refrescar();
    expect(sesion.estado.alta).toEqual({ esperaMin: 20, contacto: "acceso@empresa.example" });
    const sin = servidor(dentro).sesion;
    await sin.refrescar();
    expect("alta" in sin.estado).toBe(false);
  });

  it("debeFirmar: un /_/yo sin «firmar» (un servidor que no lo dice) no apaga la firma", async () => {
    const { sesion } = servidor(dentro);
    await sesion.refrescar();
    expect(sesion.firmaEn("kb-a")).toBeUndefined();
    expect(sesion.debeFirmar("kb-a")).toBe(true);
  });

  it("debeFirmar: mientras /_/yo no se sabe, que sí; después, lo que diga para esa KB", async () => {
    const { sesion } = servidor(() => ({
      status: 200,
      cuerpo: JSON.stringify({ ...YO, firmar: ["kb-a"] }),
    }));
    expect(sesion.debeFirmar("kb-a")).toBe(true);
    expect(sesion.debeFirmar("kb-b")).toBe(true);
    expect(sesion.firmaEn("kb-b")).toBeUndefined();
    await sesion.refrescar();
    expect(sesion.debeFirmar("kb-a")).toBe(true);
    expect(sesion.debeFirmar("kb-b")).toBe(false);
  });

  it("leerYo: la espera del alta y el buzón (sin ellos, nada); lo que no tiene su forma, no", () => {
    expect(leerYo(JSON.stringify(YO)).alta).toEqual({});
    expect(
      leerYo(JSON.stringify({ ...YO, esperaAltaMin: 20, contactoAcceso: "acceso@empresa.example" }))
        .alta,
    ).toEqual({ esperaMin: 20, contacto: "acceso@empresa.example" });
    for (const malo of [
      { esperaAltaMin: 0 },
      { esperaAltaMin: 241 },
      { esperaAltaMin: 1.5 },
      { esperaAltaMin: "20" },
      { esperaAltaMin: null },
      { contactoAcceso: "" },
      { contactoAcceso: "sin-arroba" },
      { contactoAcceso: "a@b.example?subject=x" },
      {
        contactoAcceso: `a@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(62)}.example`,
      },
      { contactoAcceso: ["a@b.example"] },
    ])
      expect(() => leerYo(JSON.stringify({ ...YO, ...malo })), JSON.stringify(malo)).toThrow(
        /forma/,
      );
  });

  it("el buzón: la misma forma que admite el servidor (configuracion.ts)", () => {
    for (const v of [
      "it@empresa.example",
      "a.b+c-d_e@sub.empresa.example",
      "a@b.co",
      "it",
      "it@localhost",
      "it@empresa.example.",
      "it@-empresa.example",
      "it @empresa.example",
      "it%40@empresa.example",
      '"it"@empresa.example',
      "ñ@empresa.example",
      "it@empresa.example\n",
      `${"a".repeat(65)}@x.example`,
    ])
      expect(BUZON.test(v), v).toBe(CORREO.test(v));
    expect(BUZON.source).toBe(CORREO.source);
    expect(ESPERA_ALTA_MIN).toEqual(TOPES.esperaAlta);
  });

  it("leerYo: las KB en las que se firma (sin el campo, no se sabe); una lista que no es de kb-id, no", () => {
    // Sin el campo (un servidor que no lo dice), no se sabe: debeFirmar dirá que sí.
    expect(leerYo(JSON.stringify(YO)).firmar).toBeUndefined();
    expect(leerYo(JSON.stringify({ ...YO, firmar: ["kb-a", "b1"] })).firmar).toEqual([
      "kb-a",
      "b1",
    ]);
    for (const malo of ["kb-a", ["KB"], [1], [""], { kb: true }])
      expect(() => leerYo(JSON.stringify({ ...YO, firmar: malo })), JSON.stringify(malo)).toThrow(
        /forma/,
      );
  });

  it("leerYo: solo con su forma (un emisor https, un sujeto, un token anti-CSRF; el nombre, si está, texto corto)", () => {
    expect(leerYo(JSON.stringify(YO)).quien.sub).toBe("persona-1");
    expect(leerYo(JSON.stringify(YO)).aud).toBe(YO.aud);
    // En el puesto, http solo a localhost o 127.0.0.1 (el authentik y el demonio de desarrollo).
    for (const local of [
      "http://localhost:9476/application/o/x/",
      "http://127.0.0.1:9478/",
      "http://127.0.0.1:9478",
    ])
      expect(leerYo(JSON.stringify({ ...YO, iss: local, aud: local })).iss).toBe(local);
    for (const malo of [
      "",
      "null",
      "[]",
      JSON.stringify({ ...YO, iss: "http://idp.example/" }),
      JSON.stringify({ ...YO, iss: "http://localhost.example/" }),
      JSON.stringify({ ...YO, iss: "http://127.0.0.1.example/" }),
      JSON.stringify({ ...YO, aud: undefined }),
      JSON.stringify({ ...YO, aud: "" }),
      JSON.stringify({ ...YO, aud: "https://" }),
      JSON.stringify({ ...YO, aud: "https:///x" }),
      JSON.stringify({ ...YO, aud: "http://demonio.example/" }),
      JSON.stringify({ ...YO, aud: "https://demonio.example/ con espacio" }),
      JSON.stringify({ ...YO, iss: "https://idp.example/ con espacio" }),
      JSON.stringify({ ...YO, sub: "" }),
      JSON.stringify({ ...YO, sub: 7 }),
      JSON.stringify({ ...YO, csrf: "con espacio y más de dieciséis" }),
      JSON.stringify({ ...YO, nombre: "x".repeat(257) }),
      JSON.stringify({ ...YO, usuario: 1 }),
    ])
      expect(() => leerYo(malo), malo).toThrow(/forma/);
  });

  it("entrar es /_/entrar del mismo origen, con la ruta de la pestaña en ?a= (codificada entera)", async () => {
    const { sesion } = servidor(dentro);
    expect(await sesion.iniciar()).toBe(`${ORIGEN}/_/entrar`);
    const ruta = `/_/editor/kb/nodo/${encodeURIComponent("a/b?c#d")}`;
    const u = new URL(await sesion.iniciar(ruta));
    expect(u.origin + u.pathname).toBe(`${ORIGEN}/_/entrar`);
    expect([...u.searchParams]).toEqual([["a", ruta]]);
    expect(u.hash).toBe("");
  });
});

describe("ControlSesion con la sesión del servidor", () => {
  function montar() {
    const { pedidos: yo, sesion } = servidor(dentro);
    const pedidas: { url: string; init: Parameters<PedirConsulta>[1] }[] = [];
    const c = new ControlSesion(sesion, ORIGEN, (url, init) => {
      pedidas.push({ url, init });
      const cuerpo = url.endsWith("/_/kb/query")
        ? { jsonrpc: "2.0", id: 1, result: { kbs: [] } }
        : url.endsWith("/_/identity/challenge")
          ? {
              challenge_id: "reto-0001",
              challenge: "texto del reto",
              expires_in: 60,
              iss: "otro",
              sub: "otro",
            }
          : { principal: `SHA256:${"B".repeat(43)}`, kind: "member", bound_by: "self" };
      return Promise.resolve({ status: 200, text: () => Promise.resolve(JSON.stringify(cuerpo)) });
    });
    const { p, recibido, mandar } = puerto();
    c.conectar(p);
    return { yo, pedidas, recibido, mandar };
  }

  it("cada saludo mira /_/yo otra vez, y el estado llega a la pestaña sin el token anti-CSRF", async () => {
    const { yo, recibido, mandar } = montar();
    await mandar({ t: "sesion/hola" });
    await mandar({ t: "sesion/hola" });
    expect(yo).toHaveLength(2);
    expect(recibido.filter((m) => m.t === "sesion/estado").at(-1)).toEqual({
      t: "sesion/estado",
      estado: { estado: "dentro", quien: { sub: "persona-1", nombre: "Persona Uno", grupos: [] } },
    });
    expect(JSON.stringify(recibido)).not.toContain(YO.csrf);
  });

  it("mis KB, el reto y la vinculación: por /_/, con la cookie y la cabecera propia, sin Authorization; el reto, con el emisor, el sujeto y la audiencia de /_/yo", async () => {
    const { pedidas, recibido, mandar } = montar();
    await mandar({ t: "sesion/hola" });
    await mandar({ t: "sesion/mis-kbs" });
    await mandar({ t: "sesion/reto", n: 1, huella: HUELLA });
    await mandar({
      t: "sesion/vincular",
      n: 2,
      cuerpo: { challenge_id: "reto-0001", public_key: "QUJD", signature: "REVG" },
    });
    expect(pedidas.map((x) => x.url)).toEqual([
      `${ORIGEN}/_/kb/query`,
      `${ORIGEN}/_/identity/challenge`,
      `${ORIGEN}/_/identity/bind`,
    ]);
    for (const { init } of pedidas) {
      expect(init.headers).toEqual({ "X-Mae-Web": "1", "Content-Type": "application/json" });
      expect(init.credentials).toBe("same-origin");
    }
    expect(recibido).toContainEqual({ t: "sesion/mis-kbs", kbs: [] });
    expect(recibido).toContainEqual({
      t: "sesion/reto",
      n: 1,
      reto: "texto del reto",
      id: "reto-0001",
      iss: YO.iss,
      sub: "persona-1",
      aud: YO.aud,
    });
    expect(recibido.some((m) => m.t === "sesion/vinculada")).toBe(true);
  });

  it("salir: la pestaña recibe el token anti-CSRF para el formulario de /_/salir, y nada más", async () => {
    const { recibido, mandar } = montar();
    await mandar({ t: "sesion/hola" });
    await mandar({ t: "sesion/salir" });
    expect(recibido.at(-1)).toEqual({ t: "sesion/salida", csrf: YO.csrf });
  });

  it("sin sesión, el reto no sale", async () => {
    const { sesion } = servidor(() => ({ status: 401, cuerpo: "" }));
    const pedidas: string[] = [];
    const c = new ControlSesion(sesion, ORIGEN, (url) => {
      pedidas.push(url);
      return Promise.reject(new Error("no"));
    });
    const { p, recibido, mandar } = puerto();
    c.conectar(p);
    await mandar({ t: "sesion/hola" });
    await mandar({ t: "sesion/reto", n: 1, huella: HUELLA });
    expect(pedidas).toEqual([]);
    expect(recibido.at(-1)).toMatchObject({ t: "sesion/error", que: "reto", n: 1 });
  });
});

describe("la configuración «servidor»", () => {
  it("con MAE_WEB_IDENTIDAD=servidor; con MAE_WEB_OIDC_* a la vez, o con otro valor, un error", () => {
    expect(desdeEntorno({ MAE_WEB_IDENTIDAD: "servidor" })).toEqual({ tipo: "servidor" });
    expect(() =>
      desdeEntorno({ MAE_WEB_IDENTIDAD: "servidor", MAE_WEB_OIDC_EMISOR: "https://idp.example/" }),
    ).toThrow(/OIDC propio/);
    expect(() => desdeEntorno({ MAE_WEB_IDENTIDAD: "oidc" })).toThrow(/no conocida/);
  });

  it("en producción vale «servidor» y nunca «desarrollo» ni el OIDC que tuvo el editor", () => {
    expect(leerIdentidad({ tipo: "servidor" }, true)).toEqual({ tipo: "servidor" });
    expect(() => leerIdentidad({ tipo: "desarrollo" }, true)).toThrow(/desarrollo/);
    expect(() =>
      leerIdentidad(
        {
          tipo: "oidc",
          emisor: "https://idp.example/",
          cliente: "c",
          audienciaDemonio: "https://mae.example",
          vuelta: "/v",
        },
        true,
      ),
    ).toThrow(/falta/);
  });
});

describe("firmaEfectiva: el demonio solo puede añadir firma, nunca quitarla", () => {
  it.each([
    [true, true, true],
    [true, false, true],
    [true, undefined, true],
    [false, true, true],
    [false, false, false],
    [false, undefined, undefined],
  ] as const)("demonio %s, servidor %s: %s", (demonio, servidor, quiere) => {
    expect(firmaEfectiva(demonio, servidor)).toBe(quiere);
  });
});

describe("FirmaDelDemonio: lo que dijo session/hello, para debe y la barra de la clave", () => {
  it("al empezar no exige nada: lo del servidor (sin saberlo, debe firma)", () => {
    const fd = new FirmaDelDemonio();
    expect(fd.debe(false)).toBe(false);
    expect(fd.debe(true)).toBe(true);
    expect(fd.debe(undefined)).toBe(true);
    expect(fd.enKb(false)).toBe(false);
    expect(fd.enKb(undefined)).toBeUndefined();
  });
  it("exigida: firma y la barra se muestra aunque el servidor diga que no; poner avisa solo si cambia", () => {
    const fd = new FirmaDelDemonio();
    expect(fd.poner(true)).toBe(true);
    expect(fd.poner(true)).toBe(false);
    expect(fd.debe(false)).toBe(true);
    expect(fd.enKb(false)).toBe(true);
    expect(fd.enKb(undefined)).toBe(true);
    // Otra conexión que ya no la exige: vuelve a lo del servidor.
    expect(fd.poner(false)).toBe(true);
    expect(fd.debe(false)).toBe(false);
  });
});

describe("signsInKb (la clave sola: ¿firma el editor en esta KB?)", () => {
  /** Un /_/yo de mentira que contesta `r` y apunta lo que le piden. */
  const yoQue = (r: { status: number; cuerpo: string } | Error) => {
    const pedidos: { url: string; init: Parameters<PedirYo>[1] }[] = [];
    const pedir: PedirYo = (url, init) => {
      pedidos.push({ url, init });
      if (r instanceof Error) return Promise.reject(r);
      return Promise.resolve({ status: r.status, text: () => Promise.resolve(r.cuerpo) });
    };
    return { pedir, pedidos };
  };
  const yo = (mas: Record<string, unknown>) =>
    yoQue({ status: 200, cuerpo: JSON.stringify({ ...YO, ...mas }) });
  it("con «firmar», si la KB está; sin él, en todas (MAE_WEB_FIRMAR_KBS=*)", async () => {
    const lista = yo({ firmar: ["docs", "notas"] });
    expect(await signsInKb("docs", lista.pedir, ORIGEN)).toBe(true);
    expect(await signsInKb("otra", lista.pedir, ORIGEN)).toBe(false);
    expect(await signsInKb("otra", yo({ firmar: [] }).pedir, ORIGEN)).toBe(false);
    expect(await signsInKb("otra", yo({}).pedir, ORIGEN)).toBe(true);
    // Lo pide a /_/yo de su origen, como el SharedWorker, con la cabecera propia.
    expect(lista.pedidos[0]?.url).toBe(`${ORIGEN}/_/yo`);
    expect(lista.pedidos[0]?.init.headers).toEqual({ "X-Mae-Web": "1" });
  });
  it("sin sesión, un fallo o una forma que no vale: null, sin lanzar", async () => {
    expect(await signsInKb("docs", yoQue({ status: 401, cuerpo: "" }).pedir, ORIGEN)).toBeNull();
    expect(await signsInKb("docs", yoQue(new Error("red")).pedir, ORIGEN)).toBeNull();
    expect(await signsInKb("docs", yoQue({ status: 200, cuerpo: "{}" }).pedir, ORIGEN)).toBeNull();
    expect(await signsInKb("docs", yo({ firmar: "docs" }).pedir, ORIGEN)).toBeNull();
  });
});
