// SPDX-License-Identifier: GPL-3.0-or-later
// Una cuenta del proveedor vinculada a una clave de MAE edita por /ws (ADR-0004, enmiendas del
// 2026-11-15 y del 2026-11-17; MAE: ADR-098 fase C y ADR-099 enmienda 2), contra el authentik de
// desarrollo y un demonio de usar y tirar con la configuración del despliegue de ejemplo (desarrollo/authentik.ts,
// configuracionDemonio: allowed_groups, identity_binding_enabled, ws_accept_bound_idp y, en las
// pruebas, un tope de sesión de 75 s): npm run test:navegador:oidc.
//
// El contrato del demonio, sin navegador (una vez): con el token en la prueba (código de autorización
// con PKCE S256, entrarDesdeLaPrueba), lo que dice el demonio en cada caso. El editor ya no tiene
// OIDC propio: entra por el servidor (oidc-editor.spec.ts).
//
// - Vinculada: session/hello con la huella de editor-c y el plazo del tope (no el del token), una
//   edición por kb/node_update que se lee en el demonio, la renovación que mueve el plazo, y una sesión que no renueva cerrada con 4401 al tope; al desvincular, la
//   renovación siguiente cierra con 4403. Un token con la firma cambiada: 401 en /ws/ticket, y error
//   invalid_token en session/renew, con el plazo de antes. Un token de la misma cuenta sin la audiencia
//   del demonio en «aud» (sin el alcance mae-daemon): 401 invalid_token en /ws/ticket y en kb/query.*,
//   e invalid_token en session/renew (MAE 0.14.168 exige «aud», ADR-052 de MAE); con ella, el ticket
//   sale. Sin vincular: 403 identity_not_bound.
//   Fuera del grupo del demonio (usuario3): 403 group_required en /ws/ticket, en kb/query.* y en
//   /identity/challenge. Y la vinculación por prueba de posesión: /identity/challenge da el reto.
import { randomBytes } from "node:crypto";
import { expect, test, type Browser } from "@playwright/test";
import * as Y from "yjs";
import {
  AUDIENCIA_DEMONIO,
  CLIENTE,
  emisor,
  GRUPO_APLICACION,
  GRUPO_DEMONIO,
  TOPE_SESION_S,
} from "../../../desarrollo/authentik.ts";
import { abrirComo, huellaEditor } from "../../../desarrollo/entorno.ts";
import {
  abrirWs,
  origenVite,
  pedirHttps,
  type RespuestaHttp,
  type SesionWs,
} from "../../../desarrollo/ws.ts";
import {
  aplicarBase64,
  cuerpoDe,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
  comprobarSembrados,
} from "../../../src/demonio/kb.ts";
import { aBase64 } from "../../../src/comun/base64.ts";
import { ALCANCES } from "../../../src/editor/oidc.ts";
import {
  conOtraFirma,
  cuentaDe,
  type CuentaProveedor,
  desvincular,
  entrarDesdeLaPrueba,
  reclamaciones,
  vincular,
} from "./oidc-comun.ts";

// El tope de la sesión y el aviso para renovar del demonio de las pruebas (desarrollo/authentik.ts,
// desarrollo/demonio/daemon.toml).
const TOPE_S = TOPE_SESION_S.pruebas;
const AVISO_S = 60;

// Cada prueba se prepara sola (vincula, desvincula, entra): una que falla no deja sin correr a las
// demás. De una en una lo hace la configuración (workers: 1 con OIDC), no el modo.
test.describe.configure({ mode: "default", timeout: 240_000 });

const kb = `vinculada-${randomBytes(4).toString("hex")}`;
const CLAVE = "editor-c" as const;
const HUELLA = () => huellaEditor(CLAVE);

/** Una KB de editor-a con un nodo, y editor-c (la clave de usuario1) como editor. */
async function crearKb(nombre: string): Promise<void> {
  const a = await abrirComo("editor-a");
  try {
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const nodo = { id: "n1", titulo: "Uno", cuerpo: "* Uno\n", creado: "0" };
    const compartida = await a.pedir("kb/share", {
      kb_id: nombre,
      name: nombre,
      creator: "editor-a",
      collection_state: estadoBase64(docColeccion(nombre, "editor-a", [nodo], id)),
      nodes: [{ id: "n1", state: estadoBase64(docNodo(nodo, id)) }],
    });
    await comprobarSembrados((m, p) => a.pedir(m, p), nombre, ["n1"], compartida);
    await a.pedir("kb/add_member", {
      kb_id: nombre,
      member: HUELLA(),
      role: "editor",
      label: CLAVE,
    });
  } finally {
    a.cerrar();
  }
}

/** El cuerpo de un nodo según el demonio, leído por mTLS como editor-a (no por la sesión probada). */
async function enElDemonio(nombre: string, nodo: string): Promise<string> {
  const c = await abrirComo("editor-a");
  try {
    const r = (await c.pedir("kb/node_fetch", { kb_id: nombre, node_id: nodo })) as {
      state: string;
    };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    return cuerpoDe(doc);
  } finally {
    c.cerrar();
  }
}

/** El kind (o, si no, error) de una negativa del escucha, y su estado. */
function negativa(r: RespuestaHttp): [number, string] {
  let o: Record<string, unknown> = {};
  try {
    o = JSON.parse(r.cuerpo) as Record<string, unknown>;
  } catch {
    // sin cuerpo JSON
  }
  const k = typeof o["kind"] === "string" ? o["kind"] : o["error"];
  return [r.estado, typeof k === "string" ? k : "?"];
}

const conToken = (t: string, extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${t}`,
  ...extra,
});

/** POST /ws/ticket con el token, desde el origen de Vite. */
function pedirTicket(t: string): Promise<RespuestaHttp> {
  return pedirHttps("POST", "/ws/ticket", conToken(t, { Origin: origenVite() }));
}

/** Una petición JSON por POST al escucha (kb/query.* en «/», o /identity/challenge). */
function postJson(ruta: string, t: string, cuerpo: unknown): Promise<RespuestaHttp> {
  return pedirHttps(
    "POST",
    ruta,
    conToken(t, { "Content-Type": "application/json" }),
    {},
    JSON.stringify(cuerpo),
  );
}

/** Abre /ws con un token (ticket y subida), y espera session/hello. */
async function abrirSesion(
  t: string,
): Promise<{ s: SesionWs; hola: Record<string, unknown>; abierta: number }> {
  const r = await pedirTicket(t);
  expect(negativa(r)[0]).toBe(200);
  const ticket = (JSON.parse(r.cuerpo) as { ticket: string }).ticket;
  const a = await abrirWs("/ws", ["mae.v1", `mae.ticket.${ticket}`], { Origin: origenVite() });
  if (!a.abierto) throw new Error(`/ws no abrió: ${String(negativa(a.respuesta))}`);
  const abierta = Date.now();
  const hola = await a.sesion.hasta((v) => v["method"] === "session/hello");
  return { s: a.sesion, hola: hola["params"] as Record<string, unknown>, abierta };
}

/** El plazo (auth_deadline, RFC 3339) en milisegundos. */
const plazoDe = (v: unknown): number => {
  const ms = typeof v === "string" ? Date.parse(v) : NaN;
  if (Number.isNaN(ms)) throw new Error("sin auth_deadline");
  return ms;
};

/**
 * Edita el nodo por la sesión: kb/join (la réplica) y kb/node_update con `texto` al final, con el
 * identificador de cliente de la clave vinculada (la valla de época).
 */
async function editarPorWs(s: SesionWs, nombre: string, texto: string): Promise<void> {
  const union = (await s.llamar("kb/join", { kb_id: nombre }))["result"] as {
    nodes?: { id: string; state: string }[];
    principal?: string;
  };
  expect(union.principal).toBe(HUELLA());
  const estado = union.nodes?.find((n) => n.id === "n1")?.state;
  if (estado === undefined) throw new Error("kb/join sin el nodo n1");
  const doc = new Y.Doc();
  aplicarBase64(doc, estado);
  doc.clientID = idClienteKb(HUELLA(), 0n);
  const antes = Y.encodeStateVector(doc);
  const cuerpo = doc.getMap("node").get("body") as Y.Text;
  cuerpo.insert(cuerpo.length, texto);
  const r = await s.llamar("kb/node_update", {
    kb_id: nombre,
    node_id: "n1",
    update: aBase64(Y.encodeStateAsUpdate(doc, antes)),
  });
  expect(r["error"]).toBeUndefined();
}

// La cuenta de usuario1 en la prueba (una entrada para todas: cada una espera a un paso TOTP nuevo).
let usuario1: CuentaProveedor | undefined;
async function anaEnLaPrueba(browser: Browser): Promise<CuentaProveedor> {
  usuario1 ??= await entrarDesdeLaPrueba(browser, "usuario1");
  return usuario1;
}

test("sin navegador, vinculada: hello con la huella vinculada y el plazo del tope; edita; renovar mueve el plazo (una firma cambiada, no); quien no renueva, 4401 al tope; desvinculada, 4410 (revocada) al renovar", async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "sin navegador: una vez basta");
  const cuenta = await anaEnLaPrueba(browser);
  // La cuenta que ve la prueba es la que ve authentik (la que usan las otras pruebas para vincular).
  expect(cuenta.iss).toBe(emisor());
  expect(cuenta.sub === (await cuentaDe("usuario1")).sub).toBe(true);
  // El token lleva el grupo del demonio y el segundo factor (lo que miran la puerta y el editor).
  const grupos = cuenta.primero["groups"];
  expect(Array.isArray(grupos) && grupos.includes(GRUPO_DEMONIO)).toBe(true);
  const amr = cuenta.primero["amr"];
  expect(Array.isArray(amr) && amr.includes("mfa")).toBe(true);
  await vincular(cuenta, CLAVE);
  const nombre = `${kb}-sin-navegador`;
  await crearKb(nombre);

  // La vinculación por prueba de posesión está encendida: el reto, para esta cuenta y esta clave.
  const reto = await postJson("/identity/challenge", await cuenta.acceso(), {
    fingerprint: HUELLA(),
  });
  expect(negativa(reto)[0]).toBe(200);
  // Con la vinculación apagada, MAE contesta también 200, con la sonda genérica del portador
  // (principal, kind, resource) y sin challenge_id: «vinculación no disponible». Por eso el reto se
  // mira entero, y sin challenge_id no hay reto.
  const dado = JSON.parse(reto.cuerpo) as Record<string, unknown>;
  expect([
    typeof dado["challenge_id"],
    typeof dado["challenge"],
    typeof dado["expires_in"],
  ]).toEqual(["string", "string", "number"]);
  const texto = JSON.parse(String(dado["challenge"])) as Record<string, unknown>;
  expect([texto["iss"], texto["sub"] === cuenta.sub, texto["fingerprint"]]).toEqual([
    cuenta.iss,
    true,
    HUELLA(),
  ]);

  // Una firma cambiada no pasa de /ws/ticket.
  expect(negativa(await pedirTicket(conOtraFirma(await cuenta.acceso())))).toEqual([
    401,
    "invalid_token",
  ]);

  // Dos sesiones a la vez: A renueva cada vez que se lo piden, B no.
  const tA = await cuenta.acceso();
  const expA = (reclamaciones(tA)["exp"] as number) * 1000;
  const A = await abrirSesion(tA);
  const B = await abrirSesion(await cuenta.acceso());
  try {
    for (const x of [A, B]) {
      expect(x.hola["principal"]).toBe(HUELLA());
      // El plazo es el del tope, no el del token (que vive 5 min).
      const resto = plazoDe(x.hola["auth_deadline"]) - x.abierta;
      expect(resto).toBeGreaterThan((TOPE_S - 10) * 1000);
      expect(resto).toBeLessThanOrEqual((TOPE_S + 2) * 1000);
    }
    expect(expA - A.abierta).toBeGreaterThan((TOPE_S + 60) * 1000);

    await editarPorWs(A.s, nombre, "por /ws. ");
    await expect.poll(() => enElDemonio(nombre, "n1"), { timeout: 30_000 }).toContain("por /ws. ");

    // A: al aviso, primero una firma cambiada (error invalid_token, el plazo no se mueve), después un
    // token renovado (el plazo se mueve).
    const plazoA = plazoDe(A.hola["auth_deadline"]);
    const aviso = await A.s.hasta(
      (v) => v["method"] === "session/renew_needed",
      (TOPE_S + 5) * 1000,
    );
    expect(plazoDe((aviso["params"] as Record<string, unknown>)["auth_deadline"])).toBe(plazoA);
    expect(Date.now()).toBeGreaterThanOrEqual(plazoA - (AVISO_S + 2) * 1000);
    const mala = await A.s.llamar("session/renew", { token: conOtraFirma(await cuenta.acceso()) });
    expect((mala["error"] as { data?: { kind?: unknown } } | undefined)?.data?.kind).toBe(
      "invalid_token",
    );
    const buena = await A.s.llamar("session/renew", { token: await cuenta.acceso() });
    const nuevo = plazoDe((buena["result"] as Record<string, unknown>)["auth_deadline"]);
    expect(nuevo - plazoA).toBeGreaterThan(5_000);
    // A sigue renovando en segundo plano mientras dure.
    let renovando = true;
    // Una función: el bucle lo vuelve a leer después de cada espera (lo cambia quien espera el cierre).
    const sigue = () => renovando;
    const renovaciones = (async () => {
      while (sigue()) {
        const n = await A.s
          .hasta((v) => v["method"] === "session/renew_needed", (TOPE_S + 5) * 1000)
          .catch(() => undefined);
        if (!n || !sigue()) return;
        await A.s.llamar("session/renew", { token: await cuenta.acceso() }).catch(() => undefined);
      }
    })();

    // B no renueva: el demonio la cierra al plazo, 4401.
    const cierreB = await B.s.cierre((TOPE_S + 15) * 1000);
    expect(cierreB.codigo).toBe(4401);
    expect(Date.now()).toBeGreaterThanOrEqual(plazoDe(B.hola["auth_deadline"]) - 1_000);

    // A, pasado el tope del primer plazo, sigue: edita otra vez.
    expect(Date.now()).toBeGreaterThan(plazoDe(A.hola["auth_deadline"]));
    await editarPorWs(A.s, nombre, "tras renovar. ");
    await expect
      .poll(() => enElDemonio(nombre, "n1"), { timeout: 30_000 })
      .toContain("tras renovar. ");

    // Desvinculada, la clave queda revocada (MAE v0.14.309, ADR-098 enmienda 5): el demonio cierra la
    // sesión en la trama siguiente, 4410 (key_revoked). Antes de 309, 4403 (principal_changed).
    await desvincular(cuenta);
    const cierreA = await A.s.cierre((TOPE_S + 15) * 1000);
    renovando = false;
    await renovaciones;
    expect(cierreA.codigo).toBe(4410);
  } finally {
    A.s.cerrar();
    B.s.cerrar();
  }
});

/** «aud» de unas reclamaciones, siempre como lista (RFC 7519 §4.1.3: una cadena o una lista). */
const audiencias = (r: Record<string, unknown>): unknown[] => [r["aud"]].flat();

test("sin navegador, vinculada: un token de la misma cuenta sin la audiencia del demonio en «aud» (sin el alcance mae-daemon) no vale: 401 invalid_token en /ws/ticket y en kb/query.*, e invalid_token en session/renew; con ella, el ticket sale", async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "sin navegador: una vez basta");
  const cuenta = await anaEnLaPrueba(browser);
  await vincular(cuenta, CLAVE);
  const sinDemonio = await entrarDesdeLaPrueba(
    browser,
    "usuario1",
    ALCANCES.filter((a) => a !== "mae-daemon"),
  );
  // La misma cuenta del mismo emisor, firmada por la misma clave (el JWKS de authentik): solo cambia
  // «aud». authentik pone ahí el client_id, y nada más sin el alcance mae-daemon.
  expect([sinDemonio.iss, sinDemonio.sub === cuenta.sub]).toEqual([cuenta.iss, true]);
  expect(audiencias(cuenta.primero)).toEqual([CLIENTE, AUDIENCIA_DEMONIO]);
  expect(audiencias(sinDemonio.primero)).toEqual([CLIENTE]);
  // Lo demás que mira el demonio, igual: el grupo del demonio.
  const grupos = sinDemonio.primero["groups"];
  expect(Array.isArray(grupos) && grupos.includes(GRUPO_DEMONIO)).toBe(true);

  // Con la audiencia, el ticket sale (la cuenta está vinculada y en el grupo); sin ella, no.
  expect(negativa(await pedirTicket(await cuenta.acceso()))[0]).toBe(200);
  expect(negativa(await pedirTicket(await sinDemonio.acceso()))).toEqual([401, "invalid_token"]);
  expect(
    negativa(
      await postJson("/", await sinDemonio.acceso(), {
        jsonrpc: "2.0",
        id: 1,
        method: "kb/query.my_kbs",
        params: {},
      }),
    ),
  ).toEqual([401, "invalid_token"]);

  // Ni dentro del socket: session/renew con él no se acepta; con uno de la audiencia, sí (la sesión
  // sigue, y lo que se negó fue el token).
  const A = await abrirSesion(await cuenta.acceso());
  try {
    const mala = await A.s.llamar("session/renew", { token: await sinDemonio.acceso() });
    expect((mala["error"] as { data?: { kind?: unknown } } | undefined)?.data?.kind).toBe(
      "invalid_token",
    );
    expect(mala["result"]).toBeUndefined();
    const buena = await A.s.llamar("session/renew", { token: await cuenta.acceso() });
    expect(buena["error"]).toBeUndefined();
    plazoDe((buena["result"] as Record<string, unknown> | undefined)?.["auth_deadline"]);
  } finally {
    A.s.cerrar();
  }
});

test("sin navegador, sin vincular: 403 identity_not_bound en /ws/ticket, y kb/query.my_kbs sin ninguna KB", async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "sin navegador: una vez basta");
  const cuenta = await anaEnLaPrueba(browser);
  await desvincular(cuenta);
  expect(negativa(await pedirTicket(await cuenta.acceso()))).toEqual([403, "identity_not_bound"]);
  const r = await postJson("/", await cuenta.acceso(), {
    jsonrpc: "2.0",
    id: 1,
    method: "kb/query.my_kbs",
    params: {},
  });
  expect([r.estado, (JSON.parse(r.cuerpo) as { result?: unknown }).result]).toEqual([
    200,
    { kbs: [] },
  ]);
  // El control: la misma pregunta, vinculada a una clave editora de una KB, sí la lista.
  await vincular(cuenta, CLAVE);
  const nombre = `${kb}-control`;
  await crearKb(nombre);
  try {
    const v = await postJson("/", await cuenta.acceso(), {
      jsonrpc: "2.0",
      id: 1,
      method: "kb/query.my_kbs",
      params: {},
    });
    const kbs = (JSON.parse(v.cuerpo) as { result?: { kbs?: { kb_id?: unknown }[] } }).result?.kbs;
    expect(kbs?.map((k) => k.kb_id)).toContain(nombre);
  } finally {
    await desvincular(cuenta);
  }
});

test("sin navegador, fuera del grupo del demonio (usuario3): 403 group_required en /ws/ticket, en kb/query.* y en /identity/challenge", async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "sin navegador: una vez basta");
  const usuario3 = await entrarDesdeLaPrueba(browser, "usuario3");
  // Pasó la puerta de authentik (su grupo) y no trae el del demonio.
  const grupos = usuario3.primero["groups"];
  expect(Array.isArray(grupos) && grupos.includes(GRUPO_APLICACION)).toBe(true);
  expect(Array.isArray(grupos) && grupos.includes(GRUPO_DEMONIO)).toBe(false);
  expect(negativa(await pedirTicket(await usuario3.acceso()))).toEqual([403, "group_required"]);
  expect(
    negativa(
      await postJson("/", await usuario3.acceso(), {
        jsonrpc: "2.0",
        id: 1,
        method: "kb/query.my_kbs",
        params: {},
      }),
    ),
  ).toEqual([403, "group_required"]);
  expect(
    negativa(
      await postJson("/identity/challenge", await usuario3.acceso(), { fingerprint: HUELLA() }),
    ),
  ).toEqual([403, "group_required"]);
});
