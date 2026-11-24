// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión OIDC en el SharedWorker (src/editor/sesion.ts, ControlSesion): lo que se dice a las
// pestañas (el estado y quién es; nunca un token), kb/query.my_kbs con el token de la sesión por el
// mismo origen, y la vuelta (solo texto). Y la configuración de la identidad (src/editor/identidad.ts):
// de dónde salen los tokens, nunca de la URL (la del servidor, en sesion-servidor.test.ts). De punta a punta: pruebas/navegador/entorno/oidc.spec.ts.
import { describe, expect, it } from "vitest";
import { desdeEntorno, leerIdentidad, RUTA_VUELTA } from "../../src/editor/identidad.ts";
import type { Estado, SesionOidc } from "../../src/editor/oidc.ts";
import {
  consultarKb,
  ControlSesion,
  type DeSesion,
  leerMisKbs,
  type PedirConsulta,
  type PuertoSesion,
  RUTA_CONSULTA,
} from "../../src/editor/sesion.ts";
import { RUTA_CONSULTA as RUTA_PASARELA } from "../../desarrollo/pasarela-c.ts";
import { tokenConReclamaciones } from "../comun/token-de-prueba.ts";

const TOKEN = tokenConReclamaciones({ sub: "s" }, "acceso");

/** Una sesión de mentira: lo que usa ControlSesion. */
function sesionFalsa() {
  const oyentes: ((e: Estado) => void)[] = [];
  const llamadas: unknown[] = [];
  let estado: Estado = { estado: "fuera", mensaje: "fuera" };
  const s = {
    get estado() {
      return estado;
    },
    alCambiar(o: (e: Estado) => void) {
      oyentes.push(o);
    },
    iniciar: () => Promise.resolve("https://idp.example/authorize?x=1"),
    completar(v: unknown) {
      llamadas.push(v);
      estado = { estado: "dentro", quien: { sub: "s", grupos: [] } };
      for (const o of oyentes) o(estado);
      return Promise.resolve(estado);
    },
    salir: () => Promise.resolve("https://idp.example/salir"),
    token: () => Promise.resolve(TOKEN),
  };
  return { s: s as unknown as SesionOidc, llamadas };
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
  it("el estado, a quien saluda y cada vez que cambia; la vuelta, solo como texto; nunca un token a una pestaña", async () => {
    const { s, llamadas } = sesionFalsa();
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
    expect(a.recibido.at(-1)).toEqual({
      t: "sesion/autorizar",
      url: "https://idp.example/authorize?x=1",
    });
    await a.mandar({ t: "sesion/vuelta", code: "c", state: "s", error: { no: "texto" }, otro: 1 });
    expect(llamadas).toEqual([{ code: "c", state: "s" }]);
    expect(a.recibido.at(-1)).toEqual({
      t: "sesion/estado",
      estado: { estado: "dentro", quien: { sub: "s", grupos: [] } },
    });
    await a.mandar({ t: "sesion/mis-kbs" });
    expect(a.recibido.at(-1)).toEqual({ t: "sesion/mis-kbs", kbs: [] });
    await a.mandar({ t: "sesion/salir" });
    expect(a.recibido.at(-1)).toEqual({ t: "sesion/salida", url: "https://idp.example/salir" });
    // kb/query.my_kbs: al mismo origen, con el token en Authorization (nunca en la URL).
    expect(pedidas).toHaveLength(1);
    expect(pedidas[0]?.url).toBe(`https://mae-web.example${RUTA_CONSULTA}`);
    expect(pedidas[0]?.init.headers["Authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(pedidas[0]?.init.body ?? "")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "kb/query.my_kbs",
      params: {},
    });
    expect(JSON.stringify(a.recibido)).not.toContain(TOKEN);
  });

  it("una pestaña que no saludó no recibe el estado; las que se despiden, tampoco", async () => {
    const { s } = sesionFalsa();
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
    await s.completar({});
    expect(a.recibido.filter((m) => m.t === "sesion/estado")).toHaveLength(2);
    expect(b.recibido.filter((m) => m.t === "sesion/estado")).toHaveLength(1);
    expect(callada.recibido).toEqual([]);
  });

  it("un error de MAE o del escucha llega como error, con el código y el tipo, sin el cuerpo", async () => {
    const { s } = sesionFalsa();
    const c = new ControlSesion(s, "https://mae-web.example", () =>
      respuesta(401, { error: "invalid_token", error_description: `nada de ${TOKEN}` }),
    );
    const a = puerto();
    c.conectar(a.p);
    await a.mandar({ t: "sesion/mis-kbs" });
    expect(a.recibido).toEqual([
      { t: "sesion/error", que: "mis-kbs", mensaje: "kb/query.my_kbs: 401 invalid_token" },
    ]);
  });
});

describe("consultarKb y leerMisKbs", () => {
  it("un error JSON-RPC: el código y data.kind; el resultado, tal cual", async () => {
    await expect(
      consultarKb("u", TOKEN, "kb/query.my_kbs", {}, () =>
        respuesta(200, { error: { code: -32002, message: "x", data: { kind: "not_member" } } }),
      ),
    ).rejects.toThrow("kb/query.my_kbs: -32002 not_member");
    await expect(
      consultarKb("u", TOKEN, "kb/query.my_kbs", {}, () => respuesta(200, { result: { kbs: [] } })),
    ).resolves.toEqual({ kbs: [] });
  });

  it("un data.kind que no es un identificador (espacios, mayúsculas, largo) no se muestra", async () => {
    for (const kind of ["no vale", "NOT_MEMBER", "a".repeat(65), `not_member\n${TOKEN}`]) {
      await expect(
        consultarKb("u", TOKEN, "kb/query.my_kbs", {}, () =>
          respuesta(200, { error: { code: -32002, message: "x", data: { kind } } }),
        ),
      ).rejects.toThrow(/^kb\/query\.my_kbs: -32002$/);
    }
    await expect(
      consultarKb("u", TOKEN, "kb/query.my_kbs", {}, () =>
        respuesta(200, { error: { code: -32002, message: "x", data: { kind: "a".repeat(64) } } }),
      ),
    ).rejects.toThrow(/^kb\/query\.my_kbs: -32002 a{64}$/);
  });

  it("una negativa del escucha: el estado y el kind de MAE si lo hay (group_required); si no, error", async () => {
    await expect(
      consultarKb("u", TOKEN, "kb/query.my_kbs", {}, () =>
        respuesta(403, {
          error: "insufficient_scope",
          error_description: "x",
          kind: "group_required",
        }),
      ),
    ).rejects.toThrow(/^kb\/query\.my_kbs: 403 group_required$/);
    await expect(
      consultarKb("u", TOKEN, "kb/query.my_kbs", {}, () =>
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

  it("la ruta de kb/query.* de la página es la de la pasarela de Vite", () => {
    expect(RUTA_CONSULTA).toBe(RUTA_PASARELA);
  });
});

describe("la configuración de la identidad", () => {
  it("de las variables: las tres, OIDC; ninguna, desarrollo; a medias, un error", () => {
    expect(desdeEntorno({})).toEqual({ tipo: "desarrollo" });
    const env = {
      MAE_WEB_OIDC_EMISOR: "https://idp.example/a/",
      MAE_WEB_OIDC_CLIENTE: "c",
      MAE_WEB_OIDC_AUDIENCIA: "https://mae.example",
    };
    expect(desdeEntorno(env)).toEqual({
      tipo: "oidc",
      emisor: "https://idp.example/a/",
      cliente: "c",
      audienciaDemonio: "https://mae.example",
      vuelta: RUTA_VUELTA,
    });
    for (const k of Object.keys(env)) {
      expect(() => desdeEntorno({ ...env, [k]: undefined }), k).toThrow(/a medias/);
      expect(() => desdeEntorno({ ...env, [k]: "" }), k).toThrow(/a medias/);
    }
  });

  it("en una construcción para producción, solo la sesión del servidor; y una configuración que no es ninguna de las conocidas, un error", () => {
    expect(() => leerIdentidad({ tipo: "desarrollo" }, true)).toThrow(/producción/);
    expect(leerIdentidad({ tipo: "servidor" }, true)).toEqual({ tipo: "servidor" });
    expect(leerIdentidad({ tipo: "desarrollo" }, false)).toEqual({ tipo: "desarrollo" });
    const oidc = desdeEntorno({
      MAE_WEB_OIDC_EMISOR: "https://idp.example/a/",
      MAE_WEB_OIDC_CLIENTE: "c",
      MAE_WEB_OIDC_AUDIENCIA: "https://mae.example",
    });
    expect(() => leerIdentidad(oidc, true)).toThrow(/producción/);
    expect(leerIdentidad(oidc, false)).toEqual(oidc);
    expect(() => leerIdentidad(undefined, false)).toThrow(/falta/);
    expect(() => leerIdentidad({ tipo: "otro" }, false)).toThrow(/falta/);
    expect(() => leerIdentidad({ ...oidc, vuelta: "https://otro.example/v" }, false)).toThrow(
      /completa/,
    );
  });

  it("la que llega al código en estas pruebas (vite.config.ts): sin las variables, desarrollo", async () => {
    const { identidad } = await import("../../src/editor/identidad.ts");
    expect(identidad()).toEqual(desdeEntorno(process.env));
  });

  it("la URL no elige la fuente de los tokens: ni parametros.ts ni las páginas leen nada de identidad en ella", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of [
      "parametros.ts",
      "indice.ts",
      "pagina.ts",
      "trabajador-compartido.ts",
      "identidad.ts",
    ]) {
      const t = readFileSync(new URL(`../../src/editor/${f}`, import.meta.url), "utf8");
      expect(t, f).not.toMatch(/searchParams\.get\(["'](oidc|identidad|fuente|token)/);
      expect(t, f).not.toMatch(/location\.(search|hash)[\s\S]{0,80}(oidc|identidad|fuente)/);
    }
  });
});
