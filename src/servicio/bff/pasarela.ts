// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que el editor pide al demonio por HTTP, a través del servidor y con el token de la persona
// (ADR-0005, enmienda del 2026-11-21): el navegador no ve nunca un token.
//
// - POST /_/kb/query: un objeto JSON-RPC de una lista cerrada de métodos y vistas (consultaPermitida),
//   al demonio en POST /; de la vista publicada, solo una respuesta que lo sea (respuestaPermitida).
// - POST /_/identity/challenge y /_/identity/bind: la vinculación de la clave (la página de la clave),
//   un objeto JSON, al demonio en la misma ruta, solo con los campos que lee (fingerprint; challenge_id,
//   public_key y signature), en texto: otro, 400 (RUTAS). POST /_/identity/unbind, igual (fingerprint):
//   quitar la clave propia (sustituir mi clave; MAE la revoca). POST /_/identity/binding con «{}»: al demonio en GET
//   /identity/binding, la vinculación de quien pregunta (su huella), para sustituirla desde otro
//   navegador.
//
// - GET /_/yo: quién es la sesión (el emisor, el sujeto y su nombre), la audiencia del demonio y su token
//   anti-CSRF (para «Salir»):
//   lo que el SharedWorker del editor necesita para su estado y para el reto de la vinculación, que la
//   pestaña firma con el emisor y el sujeto de la sesión. Sin sesión, 401.
//
// Las tres de POST, como el ticket (ws.ts): una página del editor (el Origin exacto, Sec-Fetch-Site y X-Mae-Web),
// una sesión viva, un tope de peticiones por persona y un cuerpo pequeño. Al demonio va el objeto ya leído
// y vuelto a escribir (nada de lo que traiga el cuerpo además de un objeto JSON), con Authorization:
// Bearer y el Origin del navegador. La respuesta del demonio vuelve con su estado si es JSON y cabe (sus
// negativas dicen kind y field, y el editor los lee); si no, 502.
import { request as pedirHttp, type IncomingMessage, type ServerResponse } from "node:http";
import { request as pedirHttps } from "node:https";
import {
  alAcabar,
  alDemonio,
  Cubos,
  avisarFallo,
  desdeElEditor,
  leerCuerpo,
  responderJson,
  seFue,
  type FuenteDeSesiones,
  type LineasPendientes,
  actividadDe,
} from "./guardas.ts";
import type { Quien } from "../../editor/oidc.ts";
import { SEARCH_MAX_CHARS } from "../../editor/tope-busqueda.ts";
import { IDENTIFICADOR, resultadoDeRespuesta } from "./pasarela-revisiones.ts";
import { esKbId } from "./rutas.ts";
import {
  dichoDemonio,
  recordarDireccion,
  SIN_RESPUESTA,
  type DichoDemonio,
  resultadoDeEstado,
  type Registro,
  type Resultado,
} from "./registro.ts";

/** En todas las KB (MAE_WEB_FIRMAR_KBS=*): lo que pide un demonio con require_signed_content_ops. */
export const TODAS = "todas";
/** Dónde firma el editor: unas KB, o TODAS. */
export type Firmar = readonly string[] | typeof TODAS;

/**
 * Los métodos de kb/query.* que el editor puede pedir: mis KB; para la revisión de documentos,
 * una revisión con sus actos y sus adjuntos (kb/query.get con params.revision); la vista
 * publicada (kb/query.get y kb/query.list
 * con params.view "published": la revisión en vigor de cada nodo, de su fuente congelada, MAE
 * ADR-113 D5); y el mapa de las plantas que MAE deriva de una KB de mapa (kb/query.floor_model,
 * ADR-121 T11b: ids, tipos, títulos y enlaces, nunca un cuerpo, de lo que esa persona puede leer; MAE
 * 0.14.260 no lo da por /ws); y la búsqueda en el texto (kb/query.search) de la vista publicada, o de
 * la copia de trabajo de una KB de solo lectura (lecturaDeTrabajo): quien lee por el directorio o solo
 * la versión publicada no tiene /ws. Lo dice consultaPermitida.
 */
export const METODOS_CONSULTA: ReadonlySet<string> = new Set([
  "kb/query.my_kbs",
  "kb/query.capabilities",
  "kb/query.get",
  "kb/query.list",
  "kb/query.search",
  "kb/query.floor_model",
]);

/** El mapa derivado: sus únicos parámetros (la KB, y el tipo de mapa si tiene varios). */
const PARAMS_MAPA: ReadonlySet<string> = new Set(["kb_id", "type"]);

/** La vista publicada: la única de kb/query.get, list y search que va por aquí (fuera de solo lectura). */
export const VISTA_PUBLICADA = "published";

const paramsDe = (cuerpo: Record<string, unknown>): Record<string, unknown> | null => {
  const p = cuerpo["params"];
  return typeof p === "object" && p !== null && !Array.isArray(p)
    ? (p as Record<string, unknown>)
    : null;
};

/**
 * Si una consulta pasa: un método de METODOS_CONSULTA, solo con sus parámetros (MAE pasa por alto los
 * que no conoce), y
 * - en kb/query.my_kbs, ninguno;
 * - en kb/query.get, la KB y el nodo, y una revisión (params.revision, un texto no vacío) o la vista
 *   publicada (params.view "published", sin revision);
 * - en kb/query.list, solo la vista publicada, con limit (de 1 a 1000) y after (un texto, o null);
 * - en kb/query.search, solo la vista publicada, y solo los parámetros de MAE (busquedaPermitida);
 * - en kb/query.floor_model, solo kb_id (un texto) y, si va, type (un texto): nada más.
 * El texto vivo de un nodo, la lista, la búsqueda de trabajo y el grafo no van por aquí (la vista por omisión de MAE es la de
 * trabajo): el editor los tiene por /ws, con su sesión de la KB. Ni pidiendo la publicada de una KB
 * sin revisión, que MAE contesta con la de trabajo: eso lo para respuestaPermitida.
 */
export function consultaPermitida(cuerpo: Record<string, unknown>): boolean {
  const metodo = cuerpo["method"];
  if (typeof metodo !== "string" || !METODOS_CONSULTA.has(metodo)) return false;
  if (metodo === "kb/query.floor_model") {
    const p = paramsDe(cuerpo);
    return (
      p !== null &&
      typeof p["kb_id"] === "string" &&
      (!Object.hasOwn(p, "type") || typeof p["type"] === "string") &&
      Object.keys(p).every((k) => PARAMS_MAPA.has(k))
    );
  }
  if (metodo === "kb/query.capabilities") {
    // Lo que se puede hacer en una KB (MAE: su cifrado, si se busca, si es de solo lectura…): solo su id.
    const p = paramsDe(cuerpo);
    return p !== null && esTexto(p["kb_id"]) && Object.keys(p).length === 1;
  }
  if (metodo === "kb/query.search") {
    const p = paramsDe(cuerpo);
    return p !== null && p["view"] === VISTA_PUBLICADA && busquedaPermitida(p, PARAMS_SEARCH);
  }
  // Cada método, solo con los parámetros que manda el editor (y lee MAE): MAE pasa por alto los que no
  // conoce, y uno que aprenda a leer después no debe llegarle por aquí sin que se mire.
  const p = cuerpo["params"] === undefined ? {} : paramsDe(cuerpo);
  if (p === null) return false;
  const claves = Object.keys(p);
  // Mis KB: ninguno.
  if (metodo === "kb/query.my_kbs") return claves.length === 0;
  if (metodo === "kb/query.list")
    return (
      p["view"] === VISTA_PUBLICADA &&
      esTexto(p["kb_id"]) &&
      claves.every((k) => PARAMS_LIST_PUBLICADA.has(k)) &&
      (!Object.hasOwn(p, "limit") || entero(p["limit"], 1, 1000)) &&
      (!Object.hasOwn(p, "after") || p["after"] === null || esTexto(p["after"]))
    );
  // kb/query.get (lo único que queda de METODOS_CONSULTA): la KB y el nodo, y la vista publicada o una
  // revisión por su id. Sin view con la revisión: no se depende de cuál de los dos atiende MAE si
  // vienen juntos.
  if (!esTexto(p["kb_id"]) || !esTexto(p["node_id"])) return false;
  if (Object.hasOwn(p, "revision"))
    return esTexto(p["revision"]) && claves.every((k) => PARAMS_GET_REVISION.has(k));
  return p["view"] === VISTA_PUBLICADA && claves.every((k) => PARAMS_GET_PUBLICADA.has(k));
}

/**
 * Los parámetros de la página publicada, de una revisión y de la lista publicada: los del editor y los
 * de los ejemplos de MAE (query_published.json, query_get_revision.json).
 */
const PARAMS_GET_PUBLICADA: ReadonlySet<string> = new Set(["kb_id", "node_id", "view"]);
const PARAMS_GET_REVISION: ReadonlySet<string> = new Set(["kb_id", "node_id", "revision"]);
const PARAMS_LIST_PUBLICADA: ReadonlySet<string> = new Set(["kb_id", "view", "limit", "after"]);

const esTexto = (x: unknown): x is string => typeof x === "string" && x !== "";

/** Los parámetros que MAE lee en kb/query.search (kb_query.rs, search_bounds), y view en la publicada. */
const PARAMS_SEARCH_TRABAJO: ReadonlySet<string> = new Set(["kb_id", "query", "limit", "offset"]);
const PARAMS_SEARCH: ReadonlySet<string> = new Set([...PARAMS_SEARCH_TRABAJO, "view"]);

const entero = (x: unknown, minimo: number, maximo: number): boolean =>
  Number.isSafeInteger(x) && (x as number) >= minimo && (x as number) <= maximo;

/** Si los parámetros de una búsqueda son solo los de `claves`, cada uno de su tipo. */
function busquedaPermitida(p: Record<string, unknown>, claves: ReadonlySet<string>): boolean {
  return (
    Object.keys(p).every((k) => claves.has(k)) &&
    esTexto(p["kb_id"]) &&
    esTexto(p["query"]) &&
    p["query"].trim().length <= SEARCH_MAX_CHARS &&
    (!Object.hasOwn(p, "limit") || entero(p["limit"], 1, 1000)) &&
    (!Object.hasOwn(p, "offset") || entero(p["offset"], 0, Number.MAX_SAFE_INTEGER))
  );
}

/** Los parámetros de una lectura de trabajo: kb/query.get, la KB y el nodo; kb/query.list, la KB y su página. */
const PARAMS_GET_TRABAJO: ReadonlySet<string> = new Set(["kb_id", "node_id"]);
const PARAMS_LIST_TRABAJO: ReadonlySet<string> = new Set(["kb_id", "limit", "after"]);
/** El grafo (MAE 676fbfd9, kb_query.rs: kb_id y reading, «declared» o «all»). */
const PARAMS_GRAFO_TRABAJO: ReadonlySet<string> = new Set(["kb_id", "reading"]);
const LECTURAS_GRAFO: ReadonlySet<unknown> = new Set([undefined, "declared", "all"]);

/**
 * La KB de una lectura de la copia de trabajo (kb/query.get de un nodo, kb/query.list o
 * kb/query.search o kb/query.graph, sin view ni revision), o null si no lo es. kb/query.graph no está en
 * METODOS_CONSULTA: solo pasa por aquí. Una lectura así solo pasa en una KB de solo lectura (la de
 * publicación, el espejo de su repositorio: MAE la da por capabilities.read_only): allí la copia de
 * trabajo es el commit que pasó la puerta, y no hay borradores que no deban verse. Lo comprueba la
 * pasarela con el demonio antes de mandarla (soloLectura). En cualquier otra, sigue por /ws.
 */
export function lecturaDeTrabajo(cuerpo: Record<string, unknown>): string | null {
  const metodo = cuerpo["method"];
  if (metodo === "kb/query.search") {
    const p = paramsDe(cuerpo);
    return p !== null && busquedaPermitida(p, PARAMS_SEARCH_TRABAJO)
      ? (p["kb_id"] as string)
      : null;
  }
  if (metodo !== "kb/query.get" && metodo !== "kb/query.list" && metodo !== "kb/query.graph")
    return null;
  const p = paramsDe(cuerpo);
  if (p === null || !esTexto(p["kb_id"])) return null;
  const claves = Object.keys(p);
  if (metodo === "kb/query.graph")
    return claves.every((k) => PARAMS_GRAFO_TRABAJO.has(k)) && LECTURAS_GRAFO.has(p["reading"])
      ? p["kb_id"]
      : null;
  if (metodo === "kb/query.get")
    return esTexto(p["node_id"]) && claves.every((k) => PARAMS_GET_TRABAJO.has(k))
      ? p["kb_id"]
      : null;
  if (!claves.every((k) => PARAMS_LIST_TRABAJO.has(k))) return null;
  const limite = p["limit"];
  if (
    limite !== undefined &&
    !(Number.isInteger(limite) && (limite as number) >= 1 && (limite as number) <= 1000)
  )
    return null;
  if (p["after"] !== undefined && typeof p["after"] !== "string") return null;
  return p["kb_id"];
}

/**
 * Cuánto se recuerda que una KB es de solo lectura (solo el sí: un no o un fallo se vuelve a
 * preguntar): 10 s. Pasar una KB a escribible (kb set-writers) deja leer su copia de trabajo por aquí,
 * como mucho, ese rato más; el demonio sigue decidiendo quién lee qué.
 */
export const SOLO_LECTURA_MS = 10_000;
/** Las KB que se recuerdan a la vez. */
const SOLO_LECTURA_MAX = 1000;
/** Lo más que trae la respuesta de kb/query.capabilities. */
const MAX_CAPACIDADES = 16 * 1024;

/**
 * Lo más que trae la respuesta de una lectura de la vista publicada o de una revisión: 2 MiB.
 * - Un documento entero (kb/query.get), que el lector muestra tal cual o no muestra: MAE no siembra
 *   un cuerpo de más de 1 MiB (seed DEFAULT_MAX_BODY_BYTES = 1 048 576), y escapado en JSON un texto
 *   org crece poco (una página de unos 300 000 bytes crece en torno a un 3 %);
 *   el doble cubre el peor caso razonable más el sobre.
 * - Una página de la lista publicada (kb/query.list): sin cuerpos, pero cada fila con sus propiedades
 *   y sus adjuntos; el lector pide POR_PAGINA (100) filas, ~20 KiB cada una antes de llegar aquí.
 * Las demás consultas, MAX_RESPUESTA.
 */
export const MAX_RESPUESTA_DOCUMENTO = 2 * 1024 * 1024;

/**
 * Lo más que trae el mapa derivado (kb/query.floor_model): 4 MiB. MAE mide unos 280 bytes por elemento y
 * 180 por fila de puertos (kb_floor_model.rs, 0.14.260): un inventario de unos cientos de nodos y
 * filas va en ~0,1 MiB, y 4 MiB caben ~10 000 elementos con sus puertos. Más, no se sirve
 * (502), nunca a medias: el editor dice que no se pudo leer.
 */
export const MAX_RESPUESTA_MAPA = 4 * 1024 * 1024;

/** El tope de la respuesta de `cuerpo` (una consulta ya permitida). */
export function topeRespuesta(cuerpo: Record<string, unknown>): number {
  const metodo = cuerpo["method"];
  if (metodo === "kb/query.floor_model") return MAX_RESPUESTA_MAPA;
  // El grafo de una KB de solo lectura: ids y aristas, hasta el tope de nodos del demonio.
  if (metodo === "kb/query.graph") return MAX_RESPUESTA_DOCUMENTO;
  const p = metodo === "kb/query.get" || metodo === "kb/query.list" ? paramsDe(cuerpo) : null;
  if (p === null) return MAX_RESPUESTA;
  if (p["view"] === VISTA_PUBLICADA) return MAX_RESPUESTA_DOCUMENTO;
  // Una lectura de trabajo (en una KB de solo lectura): un documento entero, o una página de la lista.
  if (lecturaDeTrabajo(cuerpo) !== null) return MAX_RESPUESTA_DOCUMENTO;
  return metodo === "kb/query.get" && typeof p["revision"] === "string"
    ? MAX_RESPUESTA_DOCUMENTO
    : MAX_RESPUESTA;
}

const esObjeto = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/**
 * Si la respuesta del demonio a una consulta ya permitida se da. La de la vista publicada tiene que
 * serlo: con la revisión apagada en la KB (o cifrada de extremo a extremo), MAE contesta view
 * "published" con la copia de trabajo (cf71d804, daemon/src/review/published.rs y kb_query.rs
 * member_get / la lista), y el texto vivo no va por aquí (consultaPermitida).
 * - kb/query.get publicada: result.revision, un objeto con state "in_force" (la vista publicada no
 *   sirve otra);
 * - kb/query.list y kb/query.search publicadas: result.view "published" (la de trabajo no lo dice).
 * Una negativa (sin result) pasa tal cual: el editor lee su kind. Lo demás, tal cual.
 */
export function respuestaPermitida(
  cuerpo: Record<string, unknown>,
  respuesta: Record<string, unknown>,
): boolean {
  const metodo = cuerpo["method"];
  if (metodo !== "kb/query.get" && metodo !== "kb/query.list" && metodo !== "kb/query.search")
    return true;
  const p = paramsDe(cuerpo);
  if (p === null || p["view"] !== VISTA_PUBLICADA) return true;
  if (!Object.hasOwn(respuesta, "result")) return true;
  const r = respuesta["result"];
  if (!esObjeto(r)) return false;
  if (metodo !== "kb/query.get") return r["view"] === VISTA_PUBLICADA;
  const revision = r["revision"];
  return esObjeto(revision) && revision["state"] === "in_force";
}
export const PETICIONES_POR_MINUTO = 120;
export const RUTA_YO = "/_/yo";
const MAX_CONSULTA = 64 * 1024;
const MAX_IDENTIDAD = 16 * 1024;
export const MAX_RESPUESTA = 256 * 1024;

/**
 * Las rutas: la del editor → la del demonio, y lo más que puede traer el cuerpo. Todas son POST desde
 * la pestaña, con las mismas defensas (origen, JSON, sesión). `leer`: al demonio va un GET sin cuerpo
 * (/identity/binding, la vinculación de quien pregunta), y de la pestaña solo se admite «{}». `campos`:
 * los únicos que puede traer el cuerpo, todos en texto (los que lee el demonio en esa ruta:
 * daemon/src/oauth_binding.rs, issue_challenge, parse_bind y unbind_own; los que manda la página de la
 * clave, src/editor/sesion.ts). Uno de más, o de otro tipo, 400 sin preguntarle.
 * Lo que falte lo dice el demonio.
 */
const RUTAS: ReadonlyMap<
  string,
  { demonio: string; max: number; leer?: true; campos?: ReadonlySet<string> }
> = new Map([
  ["/_/kb/query", { demonio: "/", max: MAX_CONSULTA }],
  [
    "/_/identity/challenge",
    { demonio: "/identity/challenge", max: MAX_IDENTIDAD, campos: new Set(["fingerprint"]) },
  ],
  [
    "/_/identity/bind",
    {
      demonio: "/identity/bind",
      max: MAX_IDENTIDAD,
      campos: new Set(["challenge_id", "public_key", "signature"]),
    },
  ],
  [
    "/_/identity/unbind",
    { demonio: "/identity/unbind", max: MAX_IDENTIDAD, campos: new Set(["fingerprint"]) },
  ],
  ["/_/identity/binding", { demonio: "/identity/binding", max: MAX_IDENTIDAD, leer: true }],
]);

/** Las rutas que van al registro, cada una con su evento (también sus negativas). */
const AL_REGISTRO: ReadonlyMap<string, "vinculacion" | "desvinculacion"> = new Map([
  ["/_/identity/bind", "vinculacion"],
  ["/_/identity/unbind", "desvinculacion"],
]);

export interface OpcionesPasarela {
  demonio: URL;
  /** El emisor OIDC de las sesiones (el iss de sus tokens). */
  emisor: string;
  /**
   * La audiencia del demonio (su canonical_resource_uri, la de los tokens): la que la página de la
   * clave firma con el reto. De la configuración del servidor, nunca de lo que diga el demonio.
   */
  audiencia: string;
  origenes: readonly string[];
  /**
   * Las KB en las que el editor firma cada edición: van en /_/yo («firmar»). TODAS: en todas; /_/yo
   * no lleva entonces «firmar», que el editor lee como «firma en todas» (sesion-servidor.ts, debeFirmar).
   */
  firmar?: Firmar;
  /**
   * Para la página de la clave, en /_/yo: a quién escribir si el acceso no llega
   * (MAE_WEB_CONTACTO_ACCESO, «contactoAcceso»), y cuántos minutos esperarlo tras vincular
   * (MAE_WEB_ESPERA_ALTA_MIN, «esperaAltaMin»). Sin ellos, la página dice lo de siempre.
   */
  contactoAcceso?: string;
  esperaAltaMin?: number;
  sesiones: FuenteDeSesiones;
  idDeSesion(req: IncomingMessage): string | null;
  peticionesPorMinuto?: number;
  /** El reloj (ms), para lo que se recuerda de las KB de solo lectura; por omisión, Date.now. */
  ahora?: () => number;
  /**
   * El registro de actividad (registro.ts): una «vinculacion» por cada /_/identity/bind de una sesión
   * viva, con el estado que se mandó. Nada del cuerpo (ni la huella de la clave ni la firma).
   */
  registro?: Registro;
  /** Las líneas que esperan a su petición al demonio, para escribirlas al parar (servidor.ts). */
  pendientes?: LineasPendientes;
}

/**
 * Si una consulta de /_/kb/query lee contenido de una KB (lo que se lee por aquí va al registro
 * de actividad, como en el lector): kb/query.get (una página, en vigor o de trabajo, o una revisión suya) es
 * «nodo», con el id del nodo si tiene forma de identificador; kb/query.list (el índice) y
 * kb/query.search (títulos y trozos de sus páginas; nunca lo buscado), «explorador».
 * Lo demás (mis KB, capacidades, el mapa) no es una lectura de contenido: null.
 * Ni una consulta ni un texto van a la línea: solo la KB (con su forma) y el id.
 */
export function lecturaDeConsulta(
  cuerpo: Record<string, unknown>,
): { kb: string; objeto: string | null; pagina: "nodo" | "explorador" } | null {
  const metodo = cuerpo["method"];
  if (metodo !== "kb/query.get" && metodo !== "kb/query.list" && metodo !== "kb/query.search")
    return null;
  const p = paramsDe(cuerpo);
  const kb = p?.["kb_id"];
  if (p === null || typeof kb !== "string" || !esKbId(kb)) return null;
  if (metodo !== "kb/query.get") return { kb, objeto: null, pagina: "explorador" };
  const nodo = p["node_id"];
  return {
    kb,
    objeto: typeof nodo === "string" && IDENTIFICADOR.test(nodo) ? nodo : null,
    pagina: "nodo",
  };
}

/** El resultado de un estado, para el registro: la regla de todos los eventos (registro.ts). */
export const resultadoDe = (estado: number): Resultado => resultadoDeEstado(estado);

/** Si `cuerpo` solo trae campos de `campos`, y todos en texto. */
function soloCampos(cuerpo: Record<string, unknown>, campos: ReadonlySet<string>): boolean {
  return Object.entries(cuerpo).every(([k, v]) => campos.has(k) && typeof v === "string");
}

/** Un objeto JSON, o null si el texto no lo es. */
export function objeto(b: Buffer): Record<string, unknown> | null {
  try {
    const v = JSON.parse(b.toString("utf8")) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Las cabeceras de una consulta al demonio: el token de la persona y el Origin del editor. */
function cabecerasAlDemonio(token: string, origen: string, largo: number): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Origin: origen,
    "Content-Type": "application/json",
    "Content-Length": String(largo),
  };
}

export function crearPasarela(o: OpcionesPasarela): {
  /** true si era una de sus rutas (y ya se contestó, o se contestará). */
  atender(req: IncomingMessage, res: ServerResponse): boolean;
} {
  const origenes = new Set(o.origenes);
  const pedir = o.demonio.protocol === "https:" ? pedirHttps : pedirHttp;
  const porMinuto = o.peticionesPorMinuto ?? PETICIONES_POR_MINUTO;
  const cubos = new Cubos(porMinuto / 60, porMinuto);
  const ahora = o.ahora ?? Date.now;
  /** Las KB que el demonio dijo de solo lectura, hasta cuándo se recuerda. */
  const soloLecturaHasta = new Map<string, number>();

  /**
   * Si la KB es de solo lectura: se pregunta al demonio (kb/query.capabilities, con el token de quien
   * lee). «si»; «no» si el demonio dice que no lo es, o se niega (quien lee no la puede leer: 401, 403
   * o una negativa de JSON-RPC); «fallo» si no contesta o contesta mal (la red, un corte, un 5xx, otra
   * forma). Ninguno de los dos deja leer; un fallo no es de la persona (502 y «error» en el registro,
   * no «denegado»).
   */
  const soloLectura = async (
    kb: string,
    token: string,
    origen: string,
  ): Promise<"si" | "no" | "fallo"> => {
    const hasta = soloLecturaHasta.get(kb);
    if (hasta !== undefined && ahora() < hasta) return "si";
    soloLecturaHasta.delete(kb);
    const salida = Buffer.from(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "kb/query.capabilities",
        params: { kb_id: kb },
      }),
    );
    const dicho = await new Promise<"si" | "no" | "fallo">((ok) => {
      const q = pedir({
        ...alDemonio(o.demonio, "/"),
        method: "POST",
        headers: cabecerasAlDemonio(token, origen, salida.length),
      });
      q.on("timeout", () => q.destroy(new Error("sin respuesta")));
      q.on("error", () => {
        ok("fallo");
      });
      q.on("response", (r) => {
        const trozos: Buffer[] = [];
        let largo = 0;
        r.on("data", (t: Buffer) => {
          largo += t.length;
          if (largo > MAX_CAPACIDADES) {
            r.destroy();
            ok("fallo");
            return;
          }
          trozos.push(t);
        });
        r.on("error", () => {
          ok("fallo");
        });
        // Cortada sin «end» ni «error»: que no (tras «end», la promesa ya está resuelta).
        r.on("close", () => {
          ok("fallo");
        });
        r.on("end", () => {
          const estado = r.statusCode ?? 0;
          if (estado === 401 || estado === 403) {
            ok("no");
            return;
          }
          const respuesta = estado === 200 ? objeto(Buffer.concat(trozos)) : null;
          if (respuesta === null) {
            ok("fallo");
            return;
          }
          if (esObjeto(respuesta["error"])) {
            ok("no");
            return;
          }
          const res = respuesta["result"];
          if (!esObjeto(res)) {
            ok("fallo");
            return;
          }
          ok(res["kb_id"] === kb && res["read_only"] === true ? "si" : "no");
        });
      });
      q.end(salida);
    });
    if (dicho === "si") {
      if (soloLecturaHasta.size >= SOLO_LECTURA_MAX) soloLecturaHasta.clear();
      soloLecturaHasta.set(kb, ahora() + SOLO_LECTURA_MS);
    }
    return dicho;
  };

  const yo = (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method !== "GET") {
      responderJson(res, 405);
      return;
    }
    // Un GET del mismo origen no siempre lleva Origin; la cabecera propia obliga a la comprobación
    // previa de CORS desde otro, y Sec-Fetch-Site lo dice si el navegador lo manda.
    const origen = req.headers.origin;
    const sitio = req.headers["sec-fetch-site"];
    if (
      req.headers["x-mae-web"] !== "1" ||
      (sitio !== undefined && sitio !== "same-origin") ||
      (origen !== undefined && !origenes.has(origen))
    ) {
      responderJson(res, 403);
      return;
    }
    const sesion = o.sesiones.de(o.idDeSesion(req), actividadDe(req));
    if (sesion === null) {
      responderJson(res, 401);
      return;
    }
    const q = sesion.quien;
    responderJson(res, 200, {
      iss: o.emisor,
      aud: o.audiencia,
      sub: q.sub,
      ...(q.nombre === undefined ? {} : { nombre: q.nombre }),
      ...(q.usuario === undefined ? {} : { usuario: q.usuario }),
      csrf: sesion.csrf,
      ...(o.firmar === TODAS ? {} : { firmar: [...(o.firmar ?? [])] }),
      ...(o.contactoAcceso === undefined ? {} : { contactoAcceso: o.contactoAcceso }),
      ...(o.esperaAltaMin === undefined ? {} : { esperaAltaMin: o.esperaAltaMin }),
    });
  };

  const atender = (req: IncomingMessage, res: ServerResponse): boolean => {
    // La dirección, ya (registro.ts): la línea puede escribirse con el socket destruido.
    recordarDireccion(req);
    if (req.url === RUTA_YO) {
      yo(req, res);
      return true;
    }
    const ruta = RUTAS.get(req.url ?? "");
    if (ruta === undefined) return false;
    // Cada /_/identity/bind va al registro (registro.ts), con lo que se le conteste, al cerrarse la
    // respuesta: también las negativas de antes de ver la sesión (405, 403, 415, 401), sin persona, y
    // si el navegador se fue antes (el demonio puede haberla hecho igual), como un error sin estado.
    const vista: {
      de?: { id: string | null; quien: Quien };
      demonio?: DichoDemonio;
      /** La lectura de contenido que se pasó (lecturaDeConsulta) y lo que contestó el demonio. */
      lectura?: NonNullable<ReturnType<typeof lecturaDeConsulta>>;
      respuesta?: Record<string, unknown>;
      /** El estado HTTP de esa respuesta del demonio. */
      estadoDemonio?: number;
    } = {};
    const evento = AL_REGISTRO.get(req.url ?? "");
    // Las líneas de esta petición, una vez cada una: al acabar la respuesta si no se pasó al demonio;
    // si se pasó, cuando acaba esa petición, por donde acabe.
    const lineas: (() => void)[] = [];
    let reenviada = false;
    let escritas = false;
    /** El navegador se fue antes de que acabara su respuesta: lo que se le escriba después no le llega. */
    let seFueAntes = false;
    const escribir = (): void => {
      if (escritas) return;
      escritas = true;
      o.pendientes?.delete(escribir);
      for (const l of lineas) l();
    };
    if (evento !== undefined && o.registro !== undefined) {
      const registro = o.registro;
      lineas.push(() => {
        const enviado = res.headersSent && !seFueAntes;
        registro.anotar({
          evento,
          req,
          sesion: vista.de?.id ?? null,
          quien: vista.de?.quien ?? null,
          // Sin navegador pero con la respuesta del demonio: la de lo que hizo; «error», si no se
          // sabe nada.
          resultado: enviado
            ? resultadoDe(res.statusCode)
            : vista.estadoDemonio !== undefined
              ? resultadoDe(vista.estadoDemonio)
              : "error",
          estado: enviado ? res.statusCode : null,
          demonio: vista.demonio ?? null,
        });
      });
    }
    // Cada lectura de contenido por /_/kb/query va al registro, como «lectura», al cerrarse la
    // respuesta: con quién, la KB, el id y el resultado (el de la negativa de MAE, si la hubo).
    if (ruta.demonio === "/" && o.registro !== undefined) {
      const registro = o.registro;
      lineas.push(() => {
        const l = vista.lectura;
        if (l === undefined) return;
        const enviado = res.headersSent && !seFueAntes;
        registro.anotar({
          evento: "lectura",
          req,
          sesion: vista.de?.id ?? null,
          quien: vista.de?.quien ?? null,
          ...l,
          resultado: resultadoDeRespuesta(
            enviado ? res.statusCode : (vista.estadoDemonio ?? null),
            vista.respuesta,
          ),
          estado: enviado ? res.statusCode : null,
          demonio: vista.demonio ?? null,
        });
      });
    }
    // Después de apuntar las líneas: si el navegador ya se fue, se escriben en seguida.
    alAcabar(res, () => {
      if (!res.writableFinished) seFueAntes = true;
      if (!reenviada) escribir();
    });
    if (req.method !== "POST") {
      responderJson(res, 405);
      return true;
    }
    const origen = req.headers.origin;
    if (origen === undefined || !desdeElEditor(req, origenes)) {
      responderJson(res, 403);
      return true;
    }
    if (!/^application\/json\s*(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      responderJson(res, 415);
      return true;
    }
    const id = o.idDeSesion(req);
    const sesion = o.sesiones.de(id, actividadDe(req));
    if (sesion === null) {
      responderJson(res, 401);
      return true;
    }
    vista.de = { id, quien: sesion.quien };
    if (!cubos.de(sesion.quien.sub).tomar()) {
      responderJson(res, 429);
      return true;
    }
    void (async () => {
      const crudo = await leerCuerpo(req, ruta.max);
      if (crudo === null) {
        responderJson(res, 413);
        return;
      }
      const cuerpo = objeto(crudo);
      if (
        cuerpo === null ||
        (ruta.leer === true && Object.keys(cuerpo).length > 0) ||
        (ruta.campos !== undefined && !soloCampos(cuerpo, ruta.campos))
      ) {
        responderJson(res, 400);
        return;
      }
      // Una lectura de trabajo: solo en una KB de solo lectura (lecturaDeTrabajo), y se pregunta con el
      // token de esta persona, ya renovado.
      const deTrabajo = ruta.demonio === "/" ? lecturaDeTrabajo(cuerpo) : null;
      if (ruta.demonio === "/" && deTrabajo === null && !consultaPermitida(cuerpo)) {
        responderJson(res, 403);
        return;
      }
      const leida = ruta.demonio === "/" ? lecturaDeConsulta(cuerpo) : null;
      if (leida !== null) vista.lectura = leida;
      const token = await sesion.token();
      // El navegador se fue mientras: su línea ya está escrita (un error, sin estado ni demonio), y al
      // demonio no se le pide nada (un acto sin su línea).
      if (seFue(res)) return;
      if (token === null) {
        responderJson(res, 401);
        return;
      }
      if (deTrabajo !== null) {
        const dicho = await soloLectura(deTrabajo, token, origen);
        if (dicho !== "si") {
          responderJson(res, dicho === "no" ? 403 : 502);
          return;
        }
      }
      // Igual tras esta espera: ni la lectura.
      if (seFue(res)) return;
      const tope = ruta.demonio === "/" ? topeRespuesta(cuerpo) : MAX_RESPUESTA;
      const salida = ruta.leer === true ? Buffer.alloc(0) : Buffer.from(JSON.stringify(cuerpo));
      const cabeceras = cabecerasAlDemonio(token, origen, salida.length);
      if (ruta.leer === true) {
        delete cabeceras["Content-Type"];
        delete cabeceras["Content-Length"];
      }
      const arriba = pedir({
        ...alDemonio(o.demonio, ruta.demonio),
        method: ruta.leer === true ? "GET" : "POST",
        headers: cabeceras,
      });
      vista.demonio = SIN_RESPUESTA;
      reenviada = true;
      o.pendientes?.add(escribir);
      // En la vuelta siguiente: un corte a medias del demonio avisa antes del «close» de la petición
      // que del «error» de la respuesta, que es el que manda el 502.
      arriba.once("close", () => {
        setImmediate(escribir);
      });
      // Si el navegador se va, una lectura no espera al demonio. Un acto (vincular, desvincular), ya
      // mandado entero, sí: cortarlo no lo deshace, y su línea dice lo que contestó.
      if (evento === undefined)
        alAcabar(res, () => {
          if (!res.writableFinished) arriba.destroy();
        });
      arriba.on("timeout", () => {
        arriba.destroy(new Error("sin respuesta"));
      });
      arriba.on("error", () => {
        if (!res.headersSent) responderJson(res, 502);
      });
      arriba.on("response", (r) => {
        vista.demonio = dichoDemonio(r.headers);
        const trozos: Buffer[] = [];
        let largo = 0;
        r.on("data", (t: Buffer) => {
          largo += t.length;
          if (largo > tope) {
            r.destroy();
            if (!res.headersSent) responderJson(res, 502);
            return;
          }
          trozos.push(t);
        });
        // Una respuesta cortada a medias no es una respuesta.
        r.on("error", () => {
          if (!res.headersSent) responderJson(res, 502);
        });
        r.on("end", () => {
          if (res.headersSent) return;
          const estado = r.statusCode ?? 0;
          const respuesta = objeto(Buffer.concat(trozos));
          // Solo un estado final de éxito o de negativa (ni 1xx ni redirecciones) con un objeto JSON.
          if (
            estado < 200 ||
            (estado >= 300 && estado < 400) ||
            estado > 599 ||
            !/^application\/json\s*(?:;|$)/i.test(r.headers["content-type"] ?? "") ||
            respuesta === null
          ) {
            responderJson(res, 502);
            return;
          }
          if (ruta.demonio === "/" && !respuestaPermitida(cuerpo, respuesta)) {
            responderJson(res, 502);
            return;
          }
          vista.respuesta = respuesta;
          vista.estadoDemonio = estado;
          responderJson(res, estado, respuesta);
        });
      });
      arriba.end(salida);
    })().catch((e: unknown) => {
      avisarFallo("pasarela", e);
      if (!res.headersSent) responderJson(res, 502);
    });
    return true;
  };
  return { atender };
}
