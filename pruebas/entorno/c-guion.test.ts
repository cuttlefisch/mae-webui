// SPDX-License-Identifier: GPL-3.0-or-later
// El guion de tramas de C (pruebas/datos/c-script-v4.json) contra el demonio de verdad (MAE 67a1f550): el
// de usar y tirar de `npm run test:entorno`, por su escucha HTTPS, con el certificado del entorno
// fijado y tokens de las identidades del entorno. Lo mismo que hace MAE con este guion
// (daemon/tests/ws_client_script_e2e.rs), desde este lado: cada escenario, con las peticiones como las
// escribe el guion, y cada respuesta comparada con su plantilla (pruebas/comun/plantilla.ts). Lo que el
// guion pide al cliente («client_checks») es del cliente del navegador, que no es de este paso: aquí
// se comprueba lo que manda el demonio.
//
// Los escenarios comparten el demonio; cada uno usa sus propias KB (el «kb-a» del guion pasa a ser una
// KB nueva en cada uno). Corren a la vez, salvo el del documento lento, que va solo y al final.
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createServer } from "node:tls";
import { afterAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { huellaEditor, type Identidad, puertoVite } from "../../desarrollo/entorno.ts";
import { crearCertificadoTls } from "../../desarrollo/tls-ws.ts";
import {
  abrirWs,
  origenVite,
  pedirHttps,
  type RespuestaHttp,
  type SesionWs,
  token,
} from "../../desarrollo/ws.ts";
import {
  aplicarBase64,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
  comprobarSembrados,
} from "../../src/demonio/kb.ts";
import { MAX_RECIBIDO } from "../../src/demonio/marcos.ts";
import { type Comprobacion, diferencias, type Sustituciones } from "../comun/plantilla.ts";
import { mostrar, tapar } from "../comun/tapar.ts";

type Obj = Record<string, unknown>;
const esObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
function obj(v: unknown, que = "valor"): Obj {
  if (!esObj(v)) throw new Error(`${que}: no es un objeto: ${mostrar(v)}`);
  return v;
}
function txt(v: unknown, que = "valor"): string {
  if (typeof v !== "string") throw new Error(`${que}: no es un texto`);
  return v;
}

interface Escenario {
  name: string;
  steps: Obj[];
}
const guion = JSON.parse(
  readFileSync(new URL("../datos/c-script-v4.json", import.meta.url), "utf-8"),
) as { format: string; scenarios: Escenario[] };

function escenario(nombre: string): Escenario {
  const e = guion.scenarios.find((x) => x.name === nombre);
  if (!e) throw new Error(`el guion no tiene el escenario «${nombre}»`);
  return e;
}

/** El paso `i` de un escenario, que tiene que ser de `lado` ("client" o "daemon"). */
function paso(e: Escenario, i: number, lado: "client" | "daemon"): Obj {
  return obj(e.steps[i]?.[lado], `el paso ${String(i)} de «${e.name}», de ${lado}`);
}

// Los valores de ejemplo del guion.
const EJEMPLO_TICKET = "TICKET-43-base64url-characters-of-256-bits";
const EJEMPLO_PRINCIPAL = "test-principal";
const KB_GUION = "kb-a";

/** El origen de las páginas de Vite (el que manda el navegador) y otro del mismo servidor. */
const ORIGEN_A = origenVite();
const ORIGEN_B = `http://localhost:${String(puertoVite())}`;

function cumple(
  quiere: unknown,
  tiene: unknown,
  subs: Sustituciones = new Map(),
  extra: string[] = [],
) {
  expect(diferencias(quiere, tiene, subs, extra).map(tapar)).toEqual([]);
}

/** Una respuesta HTTP contra un paso «daemon»: estado, json y, si lo pide, WWW-Authenticate. */
function cumpleHttp(quiere: Obj, r: RespuestaHttp, subs: Sustituciones = new Map()) {
  expect(r.estado, tapar(r.cuerpo)).toBe(quiere["status"]);
  cumple(quiere["json"], JSON.parse(r.cuerpo), subs);
  if (quiere["www_authenticate"] === true) {
    expect(r.cabeceras["www-authenticate"], "el paso pide WWW-Authenticate").toBeTruthy();
  }
}

/** Las cabeceras de un paso «client», con lo que hay que cambiar cambiado. */
function cabecerasDe(p: Obj, cambios: Record<string, string> = {}): Record<string, string> {
  const fuera: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(p["headers"] ?? {}, "cabeceras"))) {
    let s = txt(v, k);
    for (const [de, a] of Object.entries(cambios)) s = s.replaceAll(de, a);
    fuera[k] = s;
  }
  return fuera;
}

/** Los subprotocolos de un paso «client», con el ticket de ejemplo cambiado por `ticket`. */
function protocolos(p: Obj, ticket: string, ejemplo = EJEMPLO_TICKET): string[] {
  const l = p["subprotocols"];
  if (!Array.isArray(l)) throw new Error("el paso no tiene subprotocolos");
  return l.map((x) => txt(x).replace(ejemplo, ticket));
}

/** Una trama del cliente del guion, con los valores de ejemplo cambiados (textos enteros). */
function trama(plantilla: unknown, cambios: Record<string, unknown>): unknown {
  if (Array.isArray(plantilla)) return plantilla.map((v) => trama(v, cambios));
  if (esObj(plantilla)) {
    return Object.fromEntries(Object.entries(plantilla).map(([k, v]) => [k, trama(v, cambios)]));
  }
  if (typeof plantilla === "string" && Object.hasOwn(cambios, plantilla)) return cambios[plantilla];
  return plantilla;
}

/** Las fechas de ejemplo del guion: comprobaciones de forma. */
const deadlines = (m: Map<string, Comprobacion>) =>
  m.set("2026-11-11T12:00:00Z", "rfc3339").set("2026-11-11T13:00:00Z", "rfc3339");

const segundos = (v: unknown): number => Date.parse(txt(v, "auth_deadline")) / 1000;
const ahora = (): number => Date.now() / 1000;
const bien = (r: Obj): boolean => r["error"] === undefined;
const kbNueva = (): string => `c-${randomBytes(4).toString("hex")}`;

const abiertas: SesionWs[] = [];
afterAll(() => {
  for (const s of abiertas) s.cerrar();
});

async function ticketDe(tok: string, origen?: string): Promise<string> {
  const r = await pedirHttps("POST", "/ws/ticket", {
    Authorization: `Bearer ${tok}`,
    ...(origen !== undefined ? { Origin: origen } : {}),
  });
  expect(r.estado, r.estado === 200 ? "" : mostrar(r.cuerpo)).toBe(200);
  return txt(obj(JSON.parse(r.cuerpo))["ticket"], "ticket");
}

/** Abre una sesión como el navegador: el ticket desde ORIGEN_A, y el ticket en los subprotocolos. */
async function conectar(tok: string): Promise<{ s: SesionWs; hola: Obj }> {
  const t = await ticketDe(tok, ORIGEN_A);
  const a = await abrirWs("/ws", ["mae.v1", `mae.ticket.${t}`], { Origin: ORIGEN_A });
  if (!a.abierto)
    throw new Error(`no abrió: ${String(a.respuesta.estado)} ${mostrar(a.respuesta.cuerpo)}`);
  abiertas.push(a.sesion);
  const hola = await a.sesion.hasta((v) => v["method"] === "session/hello");
  return { s: a.sesion, hola };
}

async function conectarComo(identidad: Identidad, ttl = "1h") {
  return conectar(await token(identidad, ttl));
}

/**
 * Comparte una KB nueva desde la sesión `s` (su dueño), con `nodos` como [id, título, cuerpo]. Su
 * nombre, `nombre` (el kb_id, si no se dice).
 */
async function compartir(
  s: SesionWs,
  kb: string,
  dueno: Identidad,
  nodos: [string, string, string][],
  nombre = kb,
): Promise<void> {
  const id = idClienteKb(huellaEditor(dueno), 0n);
  const coleccion = docColeccion(
    nombre,
    huellaEditor(dueno),
    nodos.map(([n, titulo]) => ({ id: n, titulo })),
    id,
  );
  const r = await s.llamar("kb/share", {
    kb_id: kb,
    name: nombre,
    collection_state: estadoBase64(coleccion),
    nodes: nodos.map(([n, titulo, cuerpo]) => ({
      id: n,
      state: estadoBase64(docNodo({ id: n, titulo, cuerpo, creado: "0" }, id)),
    })),
  });
  expect(r["error"], mostrar(r)).toBeUndefined();
  await comprobarSembrados(
    async (m, p) => {
      const x = await s.llamar(m, p);
      if (x["error"] !== undefined) throw new Error(mostrar(x));
      return x["result"];
    },
    kb,
    nodos.map(([n]) => n),
    r["result"],
  );
}

/**
 * Una réplica de `nodo` desde lo que devolvió kb/join, que escribe con el identificador de cliente
 * del principal en la época de kb/join (el identificador, después de cargar el estado).
 */
function escritor(unido: Obj, nodo: string, principal: string): Y.Doc {
  const r = obj(unido["result"], "kb/join");
  const nodos = r["nodes"];
  if (!Array.isArray(nodos)) throw new Error("kb/join sin nodes");
  const n = nodos.map((x) => obj(x)).find((x) => x["id"] === nodo);
  if (!n) throw new Error(`kb/join sin el nodo ${nodo}`);
  const epoca = r["epoch"];
  if (typeof epoca !== "number") throw new Error("kb/join sin epoch");
  const doc = new Y.Doc();
  aplicarBase64(doc, txt(n["state"], "state"));
  doc.clientID = idClienteKb(principal, BigInt(epoca));
  return doc;
}

/** Lo que cambia `f` en `doc`, en v1 y base64. */
function cambio(doc: Y.Doc, f: (nodo: Y.Map<unknown>) => void): string {
  const antes = Y.encodeStateVector(doc);
  doc.transact(() => {
    f(doc.getMap("node"));
  });
  return Buffer.from(Y.encodeStateAsUpdate(doc, antes)).toString("base64");
}

function ponerTitulo(doc: Y.Doc, titulo: string): string {
  return cambio(doc, (n) => {
    const t = n.get("title") as Y.Text;
    t.delete(0, t.length);
    t.insert(0, titulo);
  });
}

function ponerMeta(doc: Y.Doc, clave: string, valor: string): string {
  return cambio(doc, (n) => {
    (n.get("meta") as Y.Map<unknown>).set(clave, valor);
  });
}

/** Un update de awareness de y-protocols con un cliente: varUint, varUint, varUint, varString. */
function awareness(cliente: number, estado: string): string {
  const b: number[] = [];
  const varUint = (n: number) => {
    while (n > 0x7f) {
      b.push((n % 0x80) | 0x80);
      n = Math.floor(n / 0x80);
    }
    b.push(n);
  };
  const json = Buffer.from(estado, "utf8");
  varUint(1);
  varUint(cliente);
  varUint(1);
  varUint(json.length);
  b.push(...json);
  return Buffer.from(b).toString("base64");
}

// ---------------------------------------------------------------------------------------------------
// Los escenarios, uno por función, como en la prueba de MAE.

/** «ticket y conexión»: el ticket, la conexión, mae.v1 sin el ticket y session/hello lo primero. */
async function ticketYConexion(sc: Escenario): Promise<void> {
  const tok = await token("editor-a", "1h");
  const pide = paso(sc, 0, "client");
  expect([pide["http"], pide["path"]]).toEqual(["POST", "/ws/ticket"]);
  const cambios = {
    "Bearer <token>": `Bearer ${tok}`,
    "<page origin>": ORIGEN_A,
    "<the same origin>": ORIGEN_A,
  };
  const r = await pedirHttps("POST", "/ws/ticket", cabecerasDe(pide, cambios));
  cumpleHttp(paso(sc, 1, "daemon"), r, new Map([[EJEMPLO_TICKET, "ticket"]]));
  // Sin CORS, el navegador no le da el ticket a la página.
  expect(r.cabeceras["access-control-allow-origin"]).toBe(ORIGEN_A);
  const previa = await pedirHttps("OPTIONS", "/ws/ticket", {
    Origin: ORIGEN_A,
    "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "authorization",
  });
  expect(previa.estado).toBe(204);
  expect(previa.cabeceras["access-control-allow-origin"]).toBe(ORIGEN_A);

  const ticket = txt(obj(JSON.parse(r.cuerpo))["ticket"]);
  const abre = paso(sc, 2, "client");
  const a = await abrirWs(
    txt(abre["websocket"]),
    protocolos(abre, ticket),
    cabecerasDe(abre, cambios),
  );
  if (!a.abierto)
    throw new Error(`no abrió: ${String(a.respuesta.estado)} ${mostrar(a.respuesta.cuerpo)}`);
  abiertas.push(a.sesion);
  expect(mostrar(a.cabeceras["sec-websocket-protocol"])).toBe(
    paso(sc, 3, "daemon")["chosen_subprotocol"],
  );
  expect(JSON.stringify(a.cabeceras).includes(ticket), "el ticket nunca vuelve").toBe(false);
  const primero = await a.sesion.siguiente();
  if (primero.t !== "trama")
    throw new Error(`lo primero no fue session/hello: ${mostrar(primero)}`);
  const subs = deadlines(new Map()).set(EJEMPLO_PRINCIPAL, { igual: huellaEditor("editor-a") });
  cumple(paso(sc, 4, "daemon")["frame"], primero.v, subs);
}

/** «ticket usado, caducado o desconocido»: las tres negativas, como el guion e iguales byte a byte. */
async function ticketsQueNoValen(sc: Escenario): Promise<void> {
  const tok = await token("editor-a", "1h");
  const pide = paso(sc, 0, "client");
  const usado = await ticketDe(tok, ORIGEN_A);
  const primera = await abrirWs("/ws", ["mae.v1", `mae.ticket.${usado}`], { Origin: ORIGEN_A });
  expect(primera.abierto).toBe(true);
  if (primera.abierto) primera.sesion.cerrar();
  const caducado = await ticketDe(tok, ORIGEN_A);
  // Un ticket vale 30 s.
  await new Promise((r) => setTimeout(r, 31_000));
  const vistas: RespuestaHttp[] = [];
  for (const t of [usado, caducado, randomBytes(32).toString("base64url")]) {
    const a = await abrirWs("/ws", protocolos(pide, t, "<used|expired|made-up>"), {
      Origin: ORIGEN_A,
    });
    if (a.abierto) {
      a.sesion.cerrar();
      throw new Error("un ticket que no vale abrió una sesión");
    }
    cumpleHttp(paso(sc, 1, "daemon"), a.respuesta);
    vistas.push(a.respuesta);
  }
  const [u, c, i] = vistas.map((r) => `${r.huella}\n\n${r.cuerpo}`);
  // Comparadas tal cual, pero lo que se escribe si no son iguales, tapado.
  expect(c === u, `caducado y usado:\n${mostrar(c)}\n---\n${mostrar(u)}`).toBe(true);
  expect(i === u, `inventado y usado:\n${mostrar(i)}\n---\n${mostrar(u)}`).toBe(true);
}

/** «credencial en la URL»: un ticket de verdad en la consulta, rechazado. */
async function credencialEnLaUrl(sc: Escenario): Promise<void> {
  const t = await ticketDe(await token("editor-a", "1h"));
  const pide = paso(sc, 0, "client");
  const ruta = txt(pide["websocket"]).replace(EJEMPLO_TICKET, t);
  expect(ruta.startsWith("/ws?")).toBe(true);
  const a = await abrirWs(ruta, protocolos(pide, t));
  if (a.abierto) throw new Error("abrió con la credencial en la URL");
  cumpleHttp(paso(sc, 1, "daemon"), a.respuesta);
}

/** «sin versión en común»: un ticket que vale, sin versión en común. */
async function sinVersionEnComun(sc: Escenario): Promise<void> {
  const t = await ticketDe(await token("editor-a", "1h"));
  const a = await abrirWs("/ws", protocolos(paso(sc, 0, "client"), t));
  if (a.abierto) throw new Error("abrió sin versión en común");
  cumpleHttp(paso(sc, 1, "daemon"), a.respuesta);
}

/** «origen fuera de la lista»: pedir un ticket desde un origen que no está. */
async function origenFuera(sc: Escenario): Promise<void> {
  const pide = paso(sc, 0, "client");
  expect(pide["path"]).toBe("/ws/ticket");
  const r = await pedirHttps("POST", "/ws/ticket", cabecerasDe(pide));
  cumpleHttp(paso(sc, 1, "daemon"), r);
  expect(r.cabeceras["access-control-allow-origin"], "sin CORS para otro origen").toBeUndefined();
}

/** «renovar antes del plazo»: session/renew_needed, y session/renew con el id del guion. */
async function renovarATiempo(sc: Escenario): Promise<void> {
  // Un token de menos de 60 s (ws_renew_lead_secs): el aviso llega enseguida.
  const { s, hola } = await conectarComo("editor-a", "30");
  const plazo = segundos(obj(hola["params"])["auth_deadline"]);
  const aviso = await s.hasta((v) => v["method"] === "session/renew_needed");
  const subs = deadlines(new Map());
  cumple(paso(sc, 0, "daemon")["frame"], aviso, subs);
  expect(ahora() < plazo, "el aviso llega antes del plazo").toBe(true);
  const pide = trama(paso(sc, 1, "client")["frame"], {
    "<new token>": await token("editor-a", "1h"),
  });
  const id = obj(pide)["id"];
  s.enviar(pide);
  const r = await s.hasta((v) => v["id"] === id && !("method" in v));
  cumple(paso(sc, 2, "daemon")["frame"], r, subs);
  expect(segundos(obj(r["result"])["auth_deadline"])).toBeGreaterThan(plazo + 60);
}

/** «renovar con otra identidad»: se cierra con 4403 principal_changed. */
async function renovarConOtra(sc: Escenario): Promise<void> {
  const { s } = await conectarComo("editor-a");
  s.enviar(
    trama(paso(sc, 0, "client")["frame"], {
      "<token for another subject>": await token("editor-b", "1h"),
    }),
  );
  const c = await s.cierre();
  expect(c).toEqual({
    codigo: obj(paso(sc, 1, "daemon")["close"])["code"],
    motivo: obj(paso(sc, 1, "daemon")["close"])["reason"],
  });
}

/** «plazo vencido»: sin renovar, se cierra con 4401 token_expired, no antes del plazo. */
async function plazoVencido(sc: Escenario): Promise<void> {
  const { s, hola } = await conectarComo("editor-a", "3");
  const plazo = segundos(obj(hola["params"])["auth_deadline"]);
  // El plazo es el del token que se pidió (3 s), no el de omisión.
  expect(plazo - ahora(), "el plazo es el del token").toBeLessThanOrEqual(4);
  const c = await s.cierre();
  expect(Math.floor(ahora()), "no antes del plazo").toBeGreaterThanOrEqual(plazo);
  const quiere = obj(paso(sc, 0, "daemon")["close"]);
  expect(c).toEqual({ codigo: quiere["code"], motivo: quiere["reason"] });
}

// El documento que no da abasto (B4), como en la prueba de MAE: quien escribe aplica TOTAL cambios a
// n1 tan rápido como el demonio los toma, en ventanas; quien lee solo lee LOTE tramas por TICK. Su
// socket avanza, pero mucho más despacio de lo que llegan los cambios: la cola de su sesión se llena y
// el demonio cierra ese documento (slow_consumer). Leer un poco en cada tick, en vez de nada, hace que
// el demonio nunca espere 5 s para escribirle (eso lo echaría entero).
//
// Más que en la prueba de MAE (1500 cambios de 4 KiB, 40 tramas por segundo, contra el demonio
// directamente): aquí, entre el demonio y la prueba están los reenvíos de puertos de Docker sin
// privilegios, y sus búferes se tragan lo que llega antes de que la cola del demonio se llene. Leer
// muy despacio a través de ellos tampoco vale: leyendo 6 tramas de 44 KB por segundo, con la máquina
// cargada (mutantes en paralelo, 2026-11-14), la sesión se cerró con 1006 antes del aviso. Lo que
// cuadra, sin medirlo: un salto con el búfer lleno no reabre la ventana hasta liberar una parte grande
// (en Linux, 1/16 de lo que admite), y si eso pasa de 5 s el demonio echa la sesión. Así que se
// lee a unos 1,7 MB/s, en pasos cortos, y se inunda con 3000 cambios de 32 KiB (unos 130 MB por el
// socket, 8 s): medido, el aviso llegó tras 490 a 1241 tramas de las de aquí; con los 1500 de 4 KiB de
// MAE, en una ejecución, no llegó.
//
// Un solo camino, sea cual sea la carga de la máquina (2026-11-15). Antes, leerDespacio tenía dos
// salidas: si la inundación acababa antes de ver el aviso (lo normal en una máquina libre: el aviso
// está detrás de lo que guardan los reenvíos de Docker), reanudaba y leía a toda velocidad; si el aviso
// llegaba con la inundación aún en marcha (con la máquina cargada, el demonio y quien escribe van más
// despacio), volvía con el socket en pausa, y «n2 sigue» no se leía nunca: la prueba caía a los 60 s.
// Ahora el lector lee siempre despacio hasta el aviso, acabe o no la inundación, y vuelve con el socket
// leyendo. Sin plazo de reloj: si ya leyó más tramas que cambios se mandaron y no hay aviso, el demonio
// lo entregó todo sin cerrar n1, y la prueba cae. TOTAL es el tope de la inundación: en cuanto el lector
// tiene el aviso, quien escribe no empieza otra ventana.
const RELLENO = 32 * 1024;
const TOTAL = 3000;
const VENTANA = 20;
/** 10 tramas de las de aquí (44 KB) cada 250 ms: unos 1,7 MB/s. */
const LOTE = 10;
const TICK_MS = 250;

function relleno(semilla: number, largo: number): string {
  let x = (semilla * 2654435761) >>> 0 || 1;
  let s = "";
  for (let i = 0; i < largo; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    s += String.fromCharCode(97 + (x % 26));
  }
  return s;
}

/**
 * `hecho`: quien escribe acabó; `enviados`: los cambios que mandó; `avisado`: el lector tiene el aviso
 * (session/doc_closed).
 */
type Fin = { hecho: boolean; enviados: number; avisado: boolean };

async function inundar(w: SesionWs, kb: string, doc: Y.Doc, fin: Fin) {
  try {
    let id = 100;
    while (id < 100 + TOTAL && !fin.avisado) {
      for (let k = 0; k < VENTANA; k++) {
        const update = ponerMeta(doc, "pad", relleno(id, RELLENO));
        w.enviar({
          jsonrpc: "2.0",
          id,
          method: "kb/node_update",
          params: { kb_id: kb, node_id: "n1", update },
        });
        fin.enviados++;
        id++;
      }
      const ultima = id - 1;
      const r = await w.hasta((v) => v["id"] === ultima && !("method" in v), 120_000);
      if (!bien(r)) throw new Error(`un cambio de la inundación falló: ${mostrar(r)}`);
    }
  } finally {
    fin.hecho = true;
  }
}

async function leerDespacio(r: SesionWs, fin: Fin): Promise<Obj> {
  const cerrado = (v: Obj) => v["method"] === "session/doc_closed";
  const antes = r.recibidas;
  try {
    for (;;) {
      const ya = r.tomar(cerrado);
      if (ya) return ya;
      if (r.ws.readyState !== r.ws.OPEN) throw new Error("la sesión se cerró antes del aviso");
      const leidas = r.recibidas - antes;
      if (fin.hecho && leidas > fin.enviados) {
        throw new Error(
          `${String(leidas)} tramas para ${String(fin.enviados)} cambios y ningún aviso: el demonio no cerró n1`,
        );
      }
      r.reanudar();
      await r.otras(LOTE, TICK_MS);
      r.pausar();
      await new Promise((x) => setTimeout(x, TICK_MS));
    }
  } finally {
    // Lo que viene después se lee de este socket: nunca vuelve en pausa.
    r.reanudar();
    fin.avisado = true;
  }
}

/**
 * «dos documentos en un socket; uno lento»: el kb/join y los cambios del guion; después, el documento
 * que no da abasto se cierra solo para esa sesión (slow_consumer), el otro sigue llegando, y el cerrado
 * se vuelve a abrir con todo.
 */
async function documentoLento(sc: Escenario): Promise<void> {
  const kb = kbNueva();
  const yo = huellaEditor("editor-a");
  const tok = await token("editor-a", "1h");
  const { s: r, hola } = await conectar(tok);
  await compartir(r, kb, "editor-a", [
    ["n1", "uno", "a"],
    ["n2", "dos", "b"],
  ]);
  const unir = obj(trama(paso(sc, 0, "client")["frame"], { [KB_GUION]: kb }));
  r.enviar(unir);
  const unido = await r.hasta((v) => v["id"] === unir["id"] && !("method" in v));
  expect(bien(unido), mostrar(unido)).toBe(true);
  // La identidad del guion: el principal de session/hello es el de kb/join.
  expect(obj(unido["result"])["principal"]).toBe(obj(hola["params"])["principal"]);
  const n1 = escritor(unido, "n1", yo);
  const n2 = escritor(unido, "n2", yo);
  for (const [i, [nodo, doc]] of (
    [
      ["n1", n1],
      ["n2", n2],
    ] as const
  ).entries()) {
    const pide = obj(
      trama(paso(sc, 1 + i, "client")["frame"], {
        [KB_GUION]: kb,
        "<base64>": ponerTitulo(doc, `${nodo} editado`),
      }),
    );
    expect(obj(pide["params"])["node_id"]).toBe(nodo);
    r.enviar(pide);
    const resp = await r.hasta((v) => v["id"] === pide["id"] && !("method" in v));
    expect(bien(resp), mostrar(resp)).toBe(true);
  }

  // Otra sesión del mismo principal inunda n1 mientras `r` lee despacio.
  const { s: w } = await conectar(tok);
  const wj = await w.llamar("kb/join", { kb_id: kb });
  const wn1 = escritor(wj, "n1", yo);
  const wn2 = escritor(wj, "n2", yo);
  const fin: Fin = { hecho: false, enviados: 0, avisado: false };
  const [aviso] = await Promise.all([leerDespacio(r, fin), inundar(w, kb, wn1, fin)]);
  const subs: Sustituciones = new Map([
    ["<document name in the envelope>", { igual: `kbn:${kb}:n1` }],
    [KB_GUION, { igual: kb }],
  ]);
  cumple(paso(sc, 3, "daemon")["frame"], aviso, subs);

  // «n2 sigue»: la misma sesión sigue recibiendo n2.
  const u = ponerTitulo(wn2, "dos sigue");
  const resp = await w.llamar("kb/node_update", { kb_id: kb, node_id: "n2", update: u });
  expect(bien(resp), mostrar(resp)).toBe(true);
  await r.hasta((v) => {
    if (v["method"] !== "notifications/sync_update") return false;
    const datos = obj(obj(obj(v["params"])["event"])["data"]);
    return datos["buffer_name"] === `kbn:${kb}:n2` && datos["update_base64"] === u;
  }, 60_000);

  // «vuelve a abrir n1 (se resincroniza)»: la copia que se trae tiene todos los cambios.
  const traido = await r.llamar("kb/node_fetch", { kb_id: kb, node_id: "n1" }, 60_000);
  expect(bien(traido), mostrar(traido, 500)).toBe(true);
  const doc = new Y.Doc();
  aplicarBase64(doc, txt(obj(traido["result"])["state"]));
  const nodo = doc.getMap("node");
  expect((nodo.get("meta") as Y.Map<unknown>).get("pad")).toBe(
    (wn1.getMap("node").get("meta") as Y.Map<unknown>).get("pad"),
  );
  expect((nodo.get("title") as Y.Text).toJSON()).toBe("n1 editado");
}

/** «miembro quitado entre renovaciones»: al renovar, editor-b pierde los documentos de esa KB. */
async function miembroQuitado(sc: Escenario): Promise<void> {
  const kb = kbNueva();
  const suya = kbNueva();
  const { s: a } = await conectarComo("editor-a");
  await compartir(a, kb, "editor-a", [["n1", "uno", "a"]]);
  const alta = await a.llamar("kb/add_member", {
    kb_id: kb,
    member: huellaEditor("editor-b"),
    role: "viewer",
    label: "editor-b",
  });
  expect(bien(alta), mostrar(alta)).toBe(true);
  // Un token de menos de 60 s: el aviso para renovar llega enseguida.
  const { s: b } = await conectarComo("editor-b", "50");
  await compartir(b, suya, "editor-b", []);
  const unido = await b.llamar("kb/join", { kb_id: kb });
  expect(bien(unido), mostrar(unido, 500)).toBe(true);
  const baja = await a.llamar("kb/remove_member", { kb_id: kb, member: huellaEditor("editor-b") });
  expect(bien(baja), mostrar(baja)).toBe(true);
  await b.hasta((v) => v["method"] === "session/renew_needed");
  const renovado = await b.llamar("session/renew", { token: await token("editor-b", "1h") });
  expect(bien(renovado), mostrar(renovado)).toBe(true);

  const quiere = obj(paso(sc, 0, "daemon")["frame"]);
  // El aviso del documento de la colección es el del nodo sin node_id.
  const params = { ...obj(quiere["params"]) };
  delete params["node_id"];
  const quiereColeccion = { ...quiere, params };
  const cerrados = new Set<string>();
  while (cerrados.size < 2) {
    const v = await b.hasta((x) => x["method"] === "session/doc_closed");
    const doc = txt(obj(v["params"])["doc"], "doc");
    const subs: Sustituciones = new Map([
      ["<document name in the envelope>", { igual: doc }],
      [KB_GUION, { igual: kb }],
    ]);
    cumple(doc.startsWith("kbn:") ? quiere : quiereColeccion, v, subs);
    cerrados.add(doc);
  }
  expect([...cerrados].sort()).toEqual([`kbc:${kb}`, `kbn:${kb}:n1`]);
  const propia = await b.llamar("sync/state_vector", { doc: `kbc:${suya}` });
  expect(bien(propia), `su otra KB y la sesión siguen: ${mostrar(propia)}`).toBe(true);
}

/** «trama demasiado grande»: una del tamaño exacto de limits.max_frame_bytes vale; una más, 1009. */
async function tramaDemasiadoGrande(sc: Escenario): Promise<void> {
  const { s, hola } = await conectarComo("editor-a");
  const tope = obj(obj(hola["params"])["limits"])["max_frame_bytes"];
  if (typeof tope !== "number") throw new Error("session/hello sin limits.max_frame_bytes");
  const deTamano = (n: number, id: number): string => {
    const cabeza = `{"jsonrpc":"2.0","id":${String(id)},"method":"$/ping","pad":"`;
    const t = `${cabeza}${"x".repeat(n - cabeza.length - 2)}"}`;
    expect(Buffer.byteLength(t)).toBe(n);
    return t;
  };
  s.enviarTexto(deTamano(tope, 1));
  const r = await s.hasta((v) => v["id"] === 1);
  expect(bien(r), `una trama del tamaño del tope se atiende: ${mostrar(r)}`).toBe(true);
  s.enviarTexto(deTamano(tope + 1, 2));
  const c = await s.cierre();
  expect(c.codigo).toBe(obj(paso(sc, 1, "daemon")["close"])["code"]);
}

/** «presencia»: sync/awareness llega a los demás con el principal sellado de quien lo manda. */
async function presencia(sc: Escenario): Promise<void> {
  const kb = kbNueva();
  const { s: a } = await conectarComo("editor-a");
  await compartir(a, kb, "editor-a", [["n1", "uno", "a"]]);
  const alta = await a.llamar("kb/add_member", {
    kb_id: kb,
    member: huellaEditor("editor-b"),
    role: "viewer",
    label: "editor-b",
  });
  expect(bien(alta), mostrar(alta)).toBe(true);
  const { s: b } = await conectarComo("editor-b");
  expect(bien(await b.llamar("kb/join", { kb_id: kb }))).toBe(true);

  const manda = obj(paso(sc, 0, "client")["frame"]);
  expect("id" in manda, "el guion manda la presencia como notificación").toBe(false);
  const ejemplo = txt(obj(manda["params"])["update"]);
  b.enviar(trama(manda, { [ejemplo]: awareness(2002, '{"user":{"name":"bob"}}'), [KB_GUION]: kb }));
  // Una ida y vuelta en la misma sesión: la presencia de editor-b ya se atendió.
  expect(bien(await b.llamar("kb/join", { kb_id: kb }))).toBe(true);

  // editor-a dice ser editor-b: lo que cuenta es el principal sellado.
  const mentira = awareness(1001, JSON.stringify({ user: { name: huellaEditor("editor-b") } }));
  a.enviar(trama(manda, { [ejemplo]: mentira, [KB_GUION]: kb }));
  const llega = await b.hasta((v) => v["method"] === "sync/awareness");
  const subs: Sustituciones = new Map([
    ["<base64>", { igual: mentira }],
    ["<clientID>", { igual: "1001" }],
    ["<sealed principal>", { igual: huellaEditor("editor-a") }],
    [KB_GUION, { igual: kb }],
  ]);
  cumple(paso(sc, 1, "daemon")["frame"], llega, subs, ["doc"]);
}

/** «emisor externo en el primer corte»: un token de otro emisor no saca ticket. */
async function emisorExterno(sc: Escenario): Promise<void> {
  // La audiencia, la de los tokens del demonio (la de verdad: un token de otra no llega a este punto).
  const propio = await token("editor-a", "60");
  const aud = obj(JSON.parse(Buffer.from(propio.split(".")[1] ?? "", "base64url").toString()))[
    "aud"
  ];
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const cabeza = b64({ alg: "HS256", typ: "JWT", kid: "idp-signing-key" });
  const cuerpo = b64({ sub: "alice@example.com", aud, iss: "https://idp.example.com", exp: 4e9 });
  const firma = createHmac("sha256", "k").update(`${cabeza}.${cuerpo}`).digest("base64url");
  const pide = paso(sc, 0, "client");
  const r = await pedirHttps(
    "POST",
    "/ws/ticket",
    cabecerasDe(pide, {
      "Bearer <token from an external issuer>": `Bearer ${cabeza}.${cuerpo}.${firma}`,
    }),
  );
  cumpleHttp(paso(sc, 1, "daemon"), r);
}

const ESCENARIOS: [string, (sc: Escenario) => Promise<void>][] = [
  ["ticket and connection", ticketYConexion],
  ["used, expired or unknown ticket", ticketsQueNoValen],
  ["credential in the URL", credencialEnLaUrl],
  ["no version in common", sinVersionEnComun],
  ["origin not on the list", origenFuera],
  ["renew before the deadline", renovarATiempo],
  ["renew as another identity", renovarConOtra],
  ["deadline passed", plazoVencido],
  ["two documents on one socket; one slow", documentoLento],
  ["member removed between renewals", miembroQuitado],
  ["frame too large", tramaDemasiadoGrande],
  ["presence", presencia],
  ["external issuer in the first slice", emisorExterno],
];
/** Va solo y al final: es el que más carga (una inundación de cambios). */
const SOLO = "two documents on one socket; one slow";

describe("el guion de C contra el demonio (MAE 67a1f550)", () => {
  it("cada escenario del guion tiene su prueba, y nada corre fuera del guion", () => {
    expect(guion.format).toBe("c-script-v4");
    expect(guion.scenarios.map((e) => e.name)).toEqual(ESCENARIOS.map(([n]) => n));
  });

  describe.concurrent("a la vez", () => {
    for (const [nombre, f] of ESCENARIOS.filter(([n]) => n !== SOLO)) {
      it(nombre, () => f(escenario(nombre)), 120_000);
    }
  });

  for (const [nombre, f] of ESCENARIOS.filter(([n]) => n === SOLO)) {
    it(nombre, () => f(escenario(nombre)), 240_000);
  }
});

/** La negativa de una renovación con ticket: siempre la misma (MAE #1006). */
function ticketInvalido(r: Obj): void {
  const e = obj(r["error"]);
  expect(e["code"]).toBe(-32600);
  expect(obj(e["data"])["kind"]).toBe("ticket_invalid");
}

describe.concurrent("C en el entorno, más allá del guion", () => {
  it("session/renew con un ticket (MAE #1006, lo que usa el editor a través del servidor): alarga el plazo; uno usado o de otro origen, la misma negativa, y el socket sigue abierto; ticket y token a la vez, invalid_params", async () => {
    const { s, hola } = await conectarComo("editor-a", "120");
    const plazo = segundos(obj(hola["params"])["auth_deadline"]);
    const tok = await token("editor-a", "1h");
    const t = await ticketDe(tok, ORIGEN_A);
    const r = await s.llamar("session/renew", { ticket: t });
    expect(bien(r), mostrar(r)).toBe(true);
    const nuevo = segundos(obj(r["result"])["auth_deadline"]);
    expect(nuevo).toBeGreaterThan(plazo + 60);
    ticketInvalido(await s.llamar("session/renew", { ticket: t }));
    ticketInvalido(await s.llamar("session/renew", { ticket: await ticketDe(tok, ORIGEN_B) }));
    const ambos = await s.llamar("session/renew", {
      ticket: await ticketDe(tok, ORIGEN_A),
      token: tok,
    });
    expect(obj(obj(obj(ambos["error"])["data"]))["kind"]).toBe("invalid_params");
    // Sigue abierto y renueva con otro ticket.
    const otra = await s.llamar("session/renew", { ticket: await ticketDe(tok, ORIGEN_A) });
    expect(bien(otra), mostrar(otra)).toBe(true);
  });

  it("session/renew con un ticket que no vale (de otro origen, inventado): el plazo no se mueve, y al vencer, 4401", async () => {
    const { s, hola } = await conectarComo("editor-a", "20");
    const plazo = segundos(obj(hola["params"])["auth_deadline"]);
    const tok = await token("editor-a", "1h");
    ticketInvalido(await s.llamar("session/renew", { ticket: await ticketDe(tok, ORIGEN_B) }));
    ticketInvalido(
      await s.llamar("session/renew", { ticket: randomBytes(32).toString("base64url") }),
    );
    const c = await s.cierre(40_000);
    expect(Math.floor(ahora()), "no antes del plazo").toBeGreaterThanOrEqual(plazo);
    expect(ahora(), "al plazo de antes, no a uno nuevo").toBeLessThan(plazo + 10);
    expect(c.codigo).toBe(4401);
  }, 60_000);

  it("session/renew con un ticket de otra identidad: 4403 principal_changed", async () => {
    const { s } = await conectarComo("editor-a");
    s.enviar({
      jsonrpc: "2.0",
      id: 1,
      method: "session/renew",
      params: { ticket: await ticketDe(await token("editor-b", "1h"), ORIGEN_A) },
    });
    expect(await s.cierre()).toEqual({ codigo: 4403, motivo: "principal_changed" });
  });

  it("un ticket sacado desde un origen no vale desde otro, ni sin origen", async () => {
    const tok = await token("editor-a", "1h");
    for (const cabeceras of [{ Origin: ORIGEN_B }, {}]) {
      const t = await ticketDe(tok, ORIGEN_A);
      const a = await abrirWs("/ws", ["mae.v1", `mae.ticket.${t}`], cabeceras);
      if (a.abierto) {
        a.sesion.cerrar();
        throw new Error(`abrió con ${mostrar(cabeceras)}`);
      }
      expect(a.respuesta.estado).toBe(401);
      expect(obj(JSON.parse(a.respuesta.cuerpo))["kind"]).toBe("ticket_invalid");
    }
    // Y desde el otro origen del servidor de Vite, con su propio ticket, sí.
    const t = await ticketDe(tok, ORIGEN_B);
    const a = await abrirWs("/ws", ["mae.v1", `mae.ticket.${t}`], { Origin: ORIGEN_B });
    expect(a.abierto).toBe(true);
    if (a.abierto) a.sesion.cerrar();
  });

  it("el principal de la sesión es la huella de la identidad del token", async () => {
    for (const quien of ["editor-b", "lector"] as const) {
      const { s, hola } = await conectarComo(quien);
      expect(obj(hola["params"])["principal"]).toBe(huellaEditor(quien));
      s.cerrar();
    }
  });

  it("session/hello da limits.max_outbound_bytes, un entero no menor que MAX_RECIBIDO (un nodo en el tope de MAE, en base64, y su sobre): el demonio puede mandar ese nodo entero (MAE 0.14.153)", async () => {
    const { s, hola } = await conectarComo("editor-b");
    s.cerrar();
    const tope = obj(obj(hola["params"])["limits"])["max_outbound_bytes"];
    expect(Number.isSafeInteger(tope), mostrar(tope)).toBe(true);
    expect(tope as number).toBeGreaterThanOrEqual(MAX_RECIBIDO);
  });

  it("kb/query.my_kbs, por el escucha HTTPS con el token de cada uno, le da sus KB con su rol, en el orden de kb_id, sin nada de los demás miembros; la de la que no es miembro no sale (MAE 0.14.153)", async () => {
    const { s: a } = await conectarComo("editor-a");
    // Dos KB nuevas, compartidas al revés del orden en que tienen que salir; editor-b, de editor en
    // una y de lector en la otra; editor-c, en ninguna. Una con nombre (el título) y otra sin él.
    const sufijo = randomBytes(4).toString("hex");
    const editora = `mias-z-${sufijo}`;
    const lectora = `mias-a-${sufijo}`;
    for (const [kb, role, nombre] of [
      [editora, "editor", "Las de editor-b"],
      [lectora, "viewer", ""],
    ] as const) {
      await compartir(a, kb, "editor-a", [["n1", "Uno", "uno"]], nombre);
      const r = await a.llamar("kb/add_member", {
        kb_id: kb,
        member: huellaEditor("editor-b"),
        role,
        label: "editor-b",
      });
      expect(r["error"], mostrar(r)).toBeUndefined();
    }
    a.cerrar();
    // kb/query.* va por POST al escucha HTTPS, con el token de quien pregunta (no por el socket).
    const de = async (quien: Identidad): Promise<Obj[]> => {
      const pregunta = { jsonrpc: "2.0", id: 1, method: "kb/query.my_kbs", params: {} };
      const h = await pedirHttps(
        "POST",
        "/",
        {
          Authorization: `Bearer ${await token(quien, "60")}`,
          "Content-Type": "application/json",
        },
        {},
        JSON.stringify(pregunta),
      );
      expect(h.estado, mostrar(h.cuerpo)).toBe(200);
      const r = obj(JSON.parse(h.cuerpo), "la respuesta");
      expect(r["error"], mostrar(r)).toBeUndefined();
      const kbs = obj(r["result"], "kb/query.my_kbs")["kbs"];
      if (!Array.isArray(kbs)) throw new Error(`kb/query.my_kbs sin kbs: ${mostrar(r)}`);
      return kbs.map((k) => obj(k, "una KB de kb/query.my_kbs"));
    };
    const nuestras = (l: Obj[]) =>
      l.filter((k) => k["kb_id"] === editora || k["kb_id"] === lectora);
    const deB = await de("editor-b");
    for (const k of deB) {
      // MAE 0.14.227 añade review_enabled (si la KB lleva la revisión de documentos).
      expect(Object.keys(k).sort()).toEqual([
        "encryption",
        "kb_id",
        "review_enabled",
        "role",
        "title",
      ]);
      expect(typeof k["review_enabled"]).toBe("boolean");
      expect(["owner", "editor", "viewer"]).toContain(k["role"]);
    }
    const ids = deB.map((k) => txt(k["kb_id"], "kb_id"));
    expect(ids).toEqual([...ids].sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y))));
    expect(nuestras(deB)).toEqual([
      { kb_id: lectora, title: null, role: "viewer", encryption: "none", review_enabled: false },
      {
        kb_id: editora,
        title: "Las de editor-b",
        role: "editor",
        encryption: "none",
        review_enabled: false,
      },
    ]);
    expect(nuestras(await de("editor-a")).map((k) => k["role"])).toEqual(["owner", "owner"]);
    expect(nuestras(await de("editor-c"))).toEqual([]);
  });

  it("los clientes del entorno no hablan con un escucha que presenta otro certificado", async () => {
    const otro = crearCertificadoTls();
    const impostor = createServer({ key: otro.clave, cert: otro.certificado }, (s) => s.end());
    impostor.listen(0, "127.0.0.1");
    await once(impostor, "listening");
    const { port } = impostor.address() as AddressInfo;
    try {
      await expect(pedirHttps("POST", "/ws/ticket", {}, { puerto: port })).rejects.toThrow(
        /self[- ]signed/i,
      );
      await expect(abrirWs("/ws", ["mae.v1"], {}, { puerto: port })).rejects.toThrow(
        /self[- ]signed/i,
      );
    } finally {
      impostor.close();
    }
  });
});
