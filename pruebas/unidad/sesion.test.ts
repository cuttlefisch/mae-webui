// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión en el SharedWorker (src/editor/sesion.ts, ControlSesion): lo que se dice a las pestañas (el
// estado y quién es; nunca el token anti-CSRF salvo para salir), y kb/query.my_kbs por el servidor
// (/_/kb/query, con la cookie y X-Mae-Web: 1, sin Authorization). Y la configuración de la identidad
// (src/editor/identidad.ts): de dónde salen los tokens, nunca de la URL, y sin OIDC propio del editor
// (la sesión del servidor, en sesion-servidor.test.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { desdeEntorno, leerIdentidad } from "../../src/editor/identidad.ts";
import type { Estado } from "../../src/editor/oidc.ts";
import { CONTROLS_TEXT } from "../../src/editor/textos-controles.ts";
import { pageHasUnsentText } from "../../src/editor/texto-sin-mandar.ts";
import {
  AVISO_ACTIVIDAD_MS,
  ClienteSesion,
  consultarKb,
  ControlSesion,
  type DeSesion,
  leerMisKbs,
  type PedirConsulta,
  type PuertoSesion,
  refrescoPeriodico,
  RUTA_CONSULTA_SERVIDOR,
  type SesionDelTrabajador,
  vigilarActividad,
} from "../../src/editor/sesion.ts";

/** Un texto del demonio que no tiene que llegar a ninguna pestaña. */
const SECRETO = "texto-libre-del-demonio-que-no-sale";
const CSRF = "c".repeat(43);

/** Una sesión del servidor de mentira, sin token: lo que usa ControlSesion. */
function sesionFalsa() {
  const oyentes: ((e: Estado) => void)[] = [];
  let estado: Estado = { estado: "fuera", mensaje: "fuera" };
  let salidas = 0;
  const s: SesionDelTrabajador = {
    get estado() {
      return estado;
    },
    get emisor() {
      return "https://idp.example/a/";
    },
    get csrf() {
      return estado.estado === "dentro" ? CSRF : undefined;
    },
    alCambiar(o: (e: Estado) => void) {
      oyentes.push(o);
    },
    iniciar: () => Promise.resolve("https://mae-web.example/_/entrar"),
    salir: () => {
      salidas++;
      return Promise.resolve();
    },
  };
  /** La sesión empezó (en la ventana de entrar, en el servidor). */
  const entrar = () => {
    estado = { estado: "dentro", quien: { sub: "s", grupos: [] } };
    for (const o of oyentes) o(estado);
  };
  return { s, entrar, salidas: () => salidas };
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

describe("ControlSesion", () => {
  it("el estado, a quien saluda y cada vez que cambia; mis KB por /_/kb/query sin Authorization; salir con el token anti-CSRF", async () => {
    const { s, entrar, salidas } = sesionFalsa();
    const pedidas: { url: string; init: Parameters<PedirConsulta>[1] }[] = [];
    const c = new ControlSesion(s, "https://mae-web.example", (url, init) => {
      pedidas.push({ url, init });
      return respuesta(200, { jsonrpc: "2.0", id: 1, result: { kbs: [] } });
    });
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/hola" });
    expect(a.recibido).toEqual([
      { t: "sesion/estado", estado: { estado: "fuera", mensaje: "fuera" } },
    ]);
    await a.mandar({ t: "sesion/entrar" });
    // Sin saber si hay cambios sin mandar (hayPendiente sin poner), que sí: a una ventana aparte.
    expect(a.recibido.at(-1)).toEqual({
      t: "sesion/autorizar",
      url: "https://mae-web.example/_/entrar",
      pendiente: true,
    });
    entrar();
    expect(a.recibido.at(-1)).toEqual({
      t: "sesion/estado",
      estado: { estado: "dentro", quien: { sub: "s", grupos: [] } },
    });
    await a.mandar({ t: "sesion/mis-kbs" });
    expect(a.recibido.at(-1)).toEqual({ t: "sesion/mis-kbs", kbs: [] });
    await a.mandar({ t: "sesion/salir" });
    expect(a.recibido.at(-1)).toEqual({ t: "sesion/salida", csrf: CSRF });
    expect(salidas()).toBe(1);
    // kb/query.my_kbs: por el servidor, con la cookie y la cabecera propia; nunca un token.
    expect(pedidas).toHaveLength(1);
    expect(pedidas[0]?.url).toBe(`https://mae-web.example${RUTA_CONSULTA_SERVIDOR}`);
    expect(RUTA_CONSULTA_SERVIDOR).toBe("/_/kb/query");
    expect(pedidas[0]?.init.headers).toEqual({
      "X-Mae-Web": "1",
      "Content-Type": "application/json",
    });
    expect(pedidas[0]?.init.credentials).toBe("same-origin");
    expect(JSON.parse(pedidas[0]?.init.body ?? "")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "kb/query.my_kbs",
      params: {},
    });
  });

  it("entrar: la URL vuelve a la ruta de la pestaña, y dice si hay cambios sin mandar", async () => {
    const { s } = sesionFalsa();
    const volveres: (string | undefined)[] = [];
    s.iniciar = (volver?: string) => {
      volveres.push(volver);
      return Promise.resolve(
        `https://mae-web.example/_/entrar?a=${encodeURIComponent(volver ?? "")}`,
      );
    };
    const c = new ControlSesion(s, "https://mae-web.example");
    let pendiente = false;
    c.hayPendiente = () => pendiente;
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/entrar", volver: "/_/editor/kb/nodo/n" });
    expect(a.recibido.at(-1)).toEqual({
      t: "sesion/autorizar",
      url: `https://mae-web.example/_/entrar?a=${encodeURIComponent("/_/editor/kb/nodo/n")}`,
      pendiente: false,
    });
    pendiente = true;
    // Una vuelta que no es texto no se pasa.
    await a.mandar({ t: "sesion/entrar", volver: 1 });
    expect(a.recibido.at(-1)).toMatchObject({ t: "sesion/autorizar", pendiente: true });
    expect(volveres).toEqual(["/_/editor/kb/nodo/n", undefined]);
  });

  it("la vuelta OIDC de antes (sesion/vuelta) ya no hace nada: ni una respuesta ni una petición", async () => {
    const { s } = sesionFalsa();
    const pedidas: string[] = [];
    const c = new ControlSesion(s, "https://mae-web.example", (url) => {
      pedidas.push(url);
      return respuesta(200, {});
    });
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/vuelta", code: "c", state: "s" });
    expect(a.recibido).toEqual([]);
    expect(pedidas).toEqual([]);
    expect(s.estado.estado).toBe("fuera");
  });

  it("sin sesión de la que salir, la salida no lleva token anti-CSRF", async () => {
    const { s } = sesionFalsa();
    const c = new ControlSesion(s, "https://mae-web.example");
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/salir" });
    expect(a.recibido).toEqual([{ t: "sesion/salida" }]);
  });

  it("una pestaña que no saludó no recibe el estado; las que se despiden, tampoco", async () => {
    const { s, entrar } = sesionFalsa();
    const c = new ControlSesion(s, "https://mae-web.example");
    const a = puerto();
    const b = puerto();
    const callada = puerto();
    c.conectar(a.p);
    c.conectar(b.p);
    c.conectar(callada.p);
    await a.mandar({ t: "sesion/hola" });
    await b.mandar({ t: "sesion/hola" });
    await b.mandar({ t: "adios" });
    entrar();
    expect(a.recibido.filter((m) => m.t === "sesion/estado")).toHaveLength(2);
    expect(b.recibido.filter((m) => m.t === "sesion/estado")).toHaveLength(1);
    expect(callada.recibido).toEqual([]);
  });

  it("un error de MAE o del escucha llega como error, con el código y el tipo, sin el cuerpo", async () => {
    const { s } = sesionFalsa();
    const c = new ControlSesion(s, "https://mae-web.example", () =>
      respuesta(401, { error: "invalid_token", error_description: `nada de ${SECRETO}` }),
    );
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/mis-kbs" });
    expect(a.recibido).toEqual([
      { t: "sesion/error", que: "mis-kbs", mensaje: "kb/query.my_kbs: 401 invalid_token" },
    ]);
  });

  it("mis KB sin sesión (401): se mira la sesión otra vez, para que la página diga que terminó; con otro fallo (403, 502), no", async () => {
    for (const [estado, veces] of [
      [401, 1],
      [403, 0],
      [502, 0],
    ] as const) {
      let miradas = 0;
      const { s } = sesionFalsa();
      s.refrescar = () => {
        miradas++;
        return Promise.resolve();
      };
      const c = new ControlSesion(s, "https://mae-web.example", () => respuesta(estado, {}));
      const a = puerto();
      c.conectar(a.p);
      await a.mandar({ t: "sesion/mis-kbs" });
      expect(a.recibido, String(estado)).toHaveLength(1);
      expect(miradas, String(estado)).toBe(veces);
    }
  });
});

describe("consultarKb y leerMisKbs", () => {
  it("un error JSON-RPC: el código y data.kind; el resultado, tal cual", async () => {
    await expect(
      consultarKb("u", "kb/query.my_kbs", {}, () =>
        respuesta(200, { error: { code: -32002, message: "x", data: { kind: "not_member" } } }),
      ),
    ).rejects.toThrow("kb/query.my_kbs: -32002 not_member");
    await expect(
      consultarKb("u", "kb/query.my_kbs", {}, () => respuesta(200, { result: { kbs: [] } })),
    ).resolves.toEqual({ kbs: [] });
  });

  it("un data.kind que no es un identificador (espacios, mayúsculas, largo) no se muestra", async () => {
    for (const kind of ["no vale", "NOT_MEMBER", "a".repeat(65), `not_member\n${SECRETO}`]) {
      await expect(
        consultarKb("u", "kb/query.my_kbs", {}, () =>
          respuesta(200, { error: { code: -32002, message: "x", data: { kind } } }),
        ),
      ).rejects.toThrow(/^kb\/query\.my_kbs: -32002$/);
    }
    await expect(
      consultarKb("u", "kb/query.my_kbs", {}, () =>
        respuesta(200, { error: { code: -32002, message: "x", data: { kind: "a".repeat(64) } } }),
      ),
    ).rejects.toThrow(/^kb\/query\.my_kbs: -32002 a{64}$/);
  });

  it("una negativa del escucha: el estado y el kind de MAE si lo hay (group_required); si no, error", async () => {
    await expect(
      consultarKb("u", "kb/query.my_kbs", {}, () =>
        respuesta(403, {
          error: "insufficient_scope",
          error_description: "x",
          kind: "group_required",
        }),
      ),
    ).rejects.toThrow(/^kb\/query\.my_kbs: 403 group_required$/);
    await expect(
      consultarKb("u", "kb/query.my_kbs", {}, () =>
        respuesta(403, { error: "insufficient_scope", kind: "no vale" }),
      ),
    ).rejects.toThrow(/^kb\/query\.my_kbs: 403$/);
  });

  it("la forma de MAE: kb_id, title (o null), role y encryption; otra cosa, un error", () => {
    const k = { kb_id: "a", title: null, role: "viewer", encryption: "none" };
    expect(leerMisKbs({ kbs: [k, { ...k, kb_id: "b", title: "B" }] })).toEqual([
      k,
      { ...k, kb_id: "b", title: "B" },
    ]);
    expect(() => leerMisKbs({})).toThrow(/lista/);
    expect(() => leerMisKbs({ kbs: [{ ...k, role: 1 }] })).toThrow(/forma/);
    expect(() => leerMisKbs({ kbs: [{ ...k, title: 1 }] })).toThrow(/forma/);
  });
});

describe("la configuración de la identidad", () => {
  it("de las variables: MAE_WEB_IDENTIDAD=servidor, la del servidor; sin ella, desarrollo; otro valor, un error", () => {
    expect(desdeEntorno({})).toEqual({ tipo: "desarrollo" });
    expect(desdeEntorno({ MAE_WEB_IDENTIDAD: "" })).toEqual({ tipo: "desarrollo" });
    expect(desdeEntorno({ MAE_WEB_IDENTIDAD: "servidor" })).toEqual({ tipo: "servidor" });
    expect(() => desdeEntorno({ MAE_WEB_IDENTIDAD: "oidc" })).toThrow(/no conocida/);
  });

  it("el editor ya no tiene OIDC propio: cualquiera de MAE_WEB_OIDC_*, sola, con las otras o con «servidor», un error que dice qué usar", () => {
    const env = {
      MAE_WEB_OIDC_EMISOR: "https://idp.example/a/",
      MAE_WEB_OIDC_CLIENTE: "c",
      MAE_WEB_OIDC_AUDIENCIA: "https://mae.example",
    };
    const casos: Record<string, string | undefined>[] = [
      env,
      { ...env, MAE_WEB_IDENTIDAD: "servidor" },
      ...Object.entries(env).map(([k, v]) => ({ [k]: v })),
      ...Object.entries(env).map(([k, v]) => ({ [k]: v, MAE_WEB_IDENTIDAD: "servidor" })),
    ];
    for (const caso of casos) {
      expect(() => desdeEntorno(caso), JSON.stringify(caso)).toThrow(
        /ya no tiene OIDC propio.*MAE_WEB_IDENTIDAD=servidor/,
      );
    }
    // Vacías, como si no estuvieran (lo que deja un `export X=` sin valor).
    expect(
      desdeEntorno({
        MAE_WEB_OIDC_EMISOR: "",
        MAE_WEB_OIDC_CLIENTE: "",
        MAE_WEB_OIDC_AUDIENCIA: "",
      }),
    ).toEqual({ tipo: "desarrollo" });
  });

  it("en una construcción para producción, solo la sesión del servidor; y una configuración que no es ninguna de las conocidas (también la «oidc» de antes), un error", () => {
    expect(() => leerIdentidad({ tipo: "desarrollo" }, true)).toThrow(/producción/);
    expect(leerIdentidad({ tipo: "servidor" }, true)).toEqual({ tipo: "servidor" });
    expect(leerIdentidad({ tipo: "desarrollo" }, false)).toEqual({ tipo: "desarrollo" });
    const oidc = {
      tipo: "oidc",
      emisor: "https://idp.example/a/",
      cliente: "c",
      audienciaDemonio: "https://mae.example",
      vuelta: "/src/editor/vuelta.html",
    };
    for (const produccion of [false, true]) {
      expect(() => leerIdentidad(oidc, produccion)).toThrow(/falta/);
      expect(() => leerIdentidad(undefined, produccion)).toThrow(/falta/);
      expect(() => leerIdentidad({ tipo: "otro" }, produccion)).toThrow(/falta/);
    }
  });

  it("la que llega al código en estas pruebas (vite.config.ts): sin las variables, desarrollo", async () => {
    const { identidad } = await import("../../src/editor/identidad.ts");
    expect(identidad()).toEqual(desdeEntorno(process.env));
  });

  it("la URL no elige la fuente de los tokens: ni parametros.ts ni las páginas leen nada de identidad en ella", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of [
      "parametros.ts",
      "app.ts",
      "vista-nodo.ts",
      "rutas.ts",
      "clave-pagina.ts",
      "trabajador-compartido.ts",
      "identidad.ts",
    ]) {
      const t = readFileSync(new URL(`../../src/editor/${f}`, import.meta.url), "utf8");
      expect(t, f).not.toMatch(/searchParams\.get\(["'](oidc|identidad|fuente|token)/);
      expect(t, f).not.toMatch(/location\.(search|hash)[\s\S]{0,80}(oidc|identidad|fuente)/);
    }
  });
});

describe("entrar desde la pestaña (ClienteSesion)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Una pestaña en `ruta` de https://mae-web.example, con su puerto, sus idas y sus ventanas. */
  function pestana(ruta = "/_/editor/kb/nodo/n") {
    vi.stubGlobal("addEventListener", () => undefined);
    const idas: string[] = [];
    const ventanas: { url: string; nombre: string; cerrada: boolean; opener: unknown }[] = [];
    let abrir = true;
    vi.stubGlobal("location", {
      pathname: ruta,
      origin: "https://mae-web.example",
      assign: (u: string) => idas.push(u),
    });
    vi.stubGlobal("open", (url: string, nombre: string) => {
      if (!abrir) return null;
      const v = { url, nombre, cerrada: false, opener: "esta pestaña" as unknown };
      ventanas.push(v);
      return {
        get closed() {
          return v.cerrada;
        },
        close: () => {
          v.cerrada = true;
        },
        set opener(o: unknown) {
          v.opener = o;
        },
        // Lo que vale al ir a otra URL: la ventana ya sin opener (se cortó antes).
        location: {
          set href(h: string) {
            v.url = v.opener === null ? h : `${h} (con opener)`;
          },
        },
      };
    });
    const mandados: unknown[] = [];
    let oyente: ((e: MessageEvent) => void) | undefined;
    const c = new ClienteSesion({
      postMessage: (m) => mandados.push(m),
      addEventListener: (_t, f) => {
        oyente = f;
      },
    });
    const errores: string[] = [];
    c.alError = (_que, m) => errores.push(m);
    const llegar = (m: DeSesion) => oyente?.({ data: m } as MessageEvent);
    return {
      c,
      idas,
      ventanas,
      mandados,
      errores,
      llegar,
      bloquear: () => {
        abrir = false;
      },
    };
  }
  const URL_ENTRAR = `https://mae-web.example/_/entrar?a=${encodeURIComponent("/_/editor/kb/nodo/n")}`;
  const DENTRO: Estado = { estado: "dentro", quien: { sub: "s", grupos: [] } };

  it("pide entrar con su ruta; sin cambios sin mandar, va en esta misma pestaña, sin ventana", () => {
    const t = pestana();
    t.c.entrar();
    expect(t.mandados.at(-1)).toEqual({ t: "sesion/entrar", volver: "/_/editor/kb/nodo/n" });
    t.llegar({ t: "sesion/autorizar", url: URL_ENTRAR, pendiente: false });
    expect(t.idas).toEqual([URL_ENTRAR]);
    expect(t.ventanas).toEqual([]);
  });

  it("con cambios sin mandar, en una ventana aparte (esta pestaña no se va), que se cierra al entrar", () => {
    const t = pestana();
    t.c.entrar();
    t.llegar({ t: "sesion/autorizar", url: URL_ENTRAR, pendiente: true });
    expect(t.idas).toEqual([]);
    // Sin opener antes de ir al proveedor: una página de otro sitio no puede mover esta pestaña.
    expect(t.ventanas).toEqual([
      { url: URL_ENTRAR, nombre: "mae-web-entrar", cerrada: false, opener: null },
    ]);
    t.llegar({ t: "sesion/estado", estado: { estado: "fuera", mensaje: "fuera" } });
    expect(t.ventanas[0]?.cerrada).toBe(false);
    t.llegar({ t: "sesion/estado", estado: DENTRO });
    expect(t.ventanas[0]?.cerrada).toBe(true);
  });

  it("con texto sin mandar en un formulario (y el cuerpo ya mandado), también en una ventana aparte", () => {
    const t = pestana();
    t.c.unsentText = () => true;
    t.c.entrar();
    t.llegar({ t: "sesion/autorizar", url: URL_ENTRAR, pendiente: false });
    expect(t.idas).toEqual([]);
    expect(t.ventanas).toEqual([
      { url: URL_ENTRAR, nombre: "mae-web-entrar", cerrada: false, opener: null },
    ]);
    t.llegar({ t: "sesion/estado", estado: DENTRO });
    expect(t.ventanas[0]?.cerrada).toBe(true);
  });

  it("mira los formularios de la página por omisión (texto-sin-mandar.ts)", () => {
    expect(pestana().c.unsentText).toBe(pageHasUnsentText);
  });

  it("una ventana bloqueada lo dice (y no se va de la pestaña: perdería los cambios)", () => {
    const t = pestana();
    t.bloquear();
    t.c.entrar();
    t.llegar({ t: "sesion/autorizar", url: URL_ENTRAR, pendiente: true });
    expect(t.idas).toEqual([]);
    expect(t.errores).toHaveLength(1);
    // En el idioma por omisión (el de ClienteSesion sin barra que diga otro).
    expect(t.errores[0]).toBe(CONTROLS_TEXT.en.session.popupBlocked);
    expect(t.errores[0]).toMatch(/unsent changes/);
  });

  it("una URL de entrar de otro origen, o que no es una URL, no se sigue, y se dice", () => {
    const t = pestana();
    const urls = ["https://otro.example/_/entrar", "no es una url", "javascript:alert(1)"];
    for (const url of urls) {
      t.llegar({ t: "sesion/autorizar", url, pendiente: false });
      t.llegar({ t: "sesion/autorizar", url, pendiente: true });
    }
    expect(t.idas).toEqual([]);
    expect(t.ventanas).toEqual([]);
    expect(t.errores).toEqual(
      urls.flatMap(() => Array<string>(2).fill(CONTROLS_TEXT.en.session.signInElsewhere)),
    );
  });
});

describe("la actividad de la sesión: lo de fondo va marcado; lo que hace la persona, se avisa", () => {
  it("mis KB de fondo llevan X-Mae-Web-Fondo: 1; las que pide la persona, no", async () => {
    const { s } = sesionFalsa();
    const cabeceras: (Record<string, string> | undefined)[] = [];
    const c = new ControlSesion(s, "https://mae-web.example", (_url, init) => {
      cabeceras.push(init.headers);
      return respuesta(200, { jsonrpc: "2.0", id: 1, result: { kbs: [] } });
    });
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/mis-kbs", fondo: true });
    await a.mandar({ t: "sesion/mis-kbs" });
    expect(cabeceras.map((h) => h?.["X-Mae-Web-Fondo"])).toEqual(["1", undefined]);
  });

  it("sesion/actividad mira /_/yo como de la persona, y solo con sesión", async () => {
    const { s, entrar } = sesionFalsa();
    const mirados: (boolean | undefined)[] = [];
    s.refrescar = (fondo?: boolean) => {
      mirados.push(fondo);
      return Promise.resolve();
    };
    const c = new ControlSesion(s, "https://mae-web.example");
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/actividad" });
    expect(mirados).toEqual([]);
    entrar();
    await a.mandar({ t: "sesion/actividad" });
    expect(mirados).toEqual([undefined]);
    expect(a.recibido).toEqual([]);
  });

  it("el temporizador no pide nada con la pestaña oculta; a la vista, pide de fondo", () => {
    const doc = { visibilityState: "hidden" };
    const pedidas: boolean[] = [];
    const tic = refrescoPeriodico(doc, (fondo) => pedidas.push(fondo));
    tic();
    expect(pedidas).toEqual([]);
    doc.visibilityState = "visible";
    tic();
    expect(pedidas).toEqual([true]);
  });

  it("teclado y puntero avisan, a lo más una vez por minuto; lo de un script, nunca", () => {
    const oyentes = new Map<string, (e: Event) => void>();
    let ahora = 1000;
    let avisos = 0;
    vigilarActividad(
      {
        addEventListener: (t: string, f: unknown) => {
          oyentes.set(t, f as (e: Event) => void);
        },
      },
      () => avisos++,
      () => ahora,
    );
    expect([...oyentes.keys()].sort()).toEqual([
      "keydown",
      "load",
      "pointerdown",
      "touchstart",
      "wheel",
    ]);
    const usar = (t: string, isTrusted = true) => oyentes.get(t)?.({ isTrusted } as Event);
    usar("keydown", false);
    expect(avisos).toBe(0);
    usar("keydown");
    ahora += AVISO_ACTIVIDAD_MS - 1;
    usar("pointerdown");
    expect(avisos).toBe(1);
    ahora += 1;
    usar("wheel");
    expect(avisos).toBe(2);
  });
});

describe("la actividad también es la de los marcos, y sigue tras un fallo de /_/yo", () => {
  function documento(marcos: unknown[] = []) {
    const oyentes = new Map<string, (e: Event) => void>();
    return {
      oyentes,
      addEventListener: (t: string, f: unknown) => {
        oyentes.set(t, f as (e: Event) => void);
      },
      querySelectorAll: () => marcos,
      usar: (t: string, isTrusted = true) => oyentes.get(t)?.({ isTrusted } as Event),
    };
  }

  it("lo de la persona en un marco que ya está, o que carga después o de nuevo, avisa", () => {
    const antes = documento();
    const pagina = documento([{ contentDocument: antes }, { contentDocument: null }]);
    let ahora = 0;
    let avisos = 0;
    vigilarActividad(
      pagina,
      () => avisos++,
      () => (ahora += AVISO_ACTIVIDAD_MS),
    );
    antes.usar("wheel");
    antes.usar("keydown", false);
    expect(avisos).toBe(1);
    for (const tipo of ["keydown", "pointerdown", "touchstart"]) {
      const despues = documento();
      pagina.oyentes.get("load")?.({ target: { contentDocument: despues } } as unknown as Event);
      despues.usar(tipo);
    }
    expect(avisos).toBe(4);
    // La carga de otra cosa (una imagen) no es un marco.
    pagina.oyentes.get("load")?.({ target: {} } as unknown as Event);
  });

  it("sesion/actividad tras un fallo de /_/yo («error») lo vuelve a leer; fuera, no", async () => {
    const { s } = sesionFalsa();
    let estado: Estado = { estado: "error", mensaje: "sin servidor" };
    let leidas = 0;
    Object.defineProperty(s, "estado", { get: () => estado });
    s.refrescar = () => {
      leidas++;
      return Promise.resolve();
    };
    const c = new ControlSesion(s, "https://mae-web.example");
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/actividad" });
    expect(leidas).toBe(1);
    estado = { estado: "fuera", mensaje: "fuera" };
    await a.mandar({ t: "sesion/actividad" });
    expect(leidas).toBe(1);
  });
});
