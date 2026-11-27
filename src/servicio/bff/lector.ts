// SPDX-License-Identifier: GPL-3.0-or-later
// El lector a través del servidor (RFC 10017): el navegador pide
// /kb/<kb-id>/<id>, /kb/<kb-id>/tags/<etiqueta>, /kb/<kb-id>/site/<nombre> (la página de un componente,
// MAE #1013), una hoja de estilo o un guion del sitio (los del demonio o los de un componente), y el
// servidor la pide al demonio con el token de la persona (la hoja y el guion, sin nada). El navegador no
// ve nunca un token.
//
// Lo que se cuida aquí:
// - solo las rutas de rutas.ts llegan al demonio, armadas de nuevo sobre el origen configurado; no se
//   siguen redirecciones;
// - las cabeceras de la respuesta las escribe el servidor; del demonio solo se leen el estado, el
//   cuerpo y las cabeceras fijadas (cabeceras.ts), que tienen que venir con su valor exacto;
// - toda negativa es la misma 404, la nuestra; sin sesión (o con un token que no se renueva), la misma
//   redirección a la entrada; un fallo del demonio, el mismo 502. Ninguna dice si una página existe.
//
// La sesión (la cookie, la entrada, renovar y salir) es de ADR-0005 y va aparte: aquí llega como
// SesionesLector.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { escapar, NO_EXISTE, paginaPropia } from "../html.ts";
import type { Quien } from "../../editor/oidc.ts";
import { cabecerasFijadas, DE_HOJA, DE_PAGINA } from "./cabeceras.ts";
import {
  dichoDemonio,
  SIN_RESPUESTA,
  type DichoDemonio,
  type PaginaLeida,
  type Registro,
  type Resultado,
} from "./registro.ts";
import { leerRuta, rutaDelLector, urlAlDemonio, type Ruta } from "./rutas.ts";
import { entrarDesde, RUTA_PROPIA, volverA } from "./volver.ts";

/** La sesión de una persona, para el lector. */
export interface SesionLector {
  /** Su token para el demonio, renovado si hace falta; null si no se puede (es como no tener sesión). */
  token(): Promise<string | null>;
  /** Para el registro de actividad: el id de la sesión (a la línea va su huella) y quién es. */
  id?: string;
  quien?: Quien;
}

export interface OpcionesLector {
  /** El origen del demonio (http o https, sin ruta): de la configuración, nunca de la petición. */
  demonio: URL;
  /** La sesión de quien pide, o null si no hay. */
  sesionDe(req: IncomingMessage): SesionLector | null;
  /**
   * Adónde se redirige sin sesión: la ruta propia de entrar (/_/entrar), a la que se añade la página
   * a la que se vuelve (volver.ts), si es una página del lector.
   */
  entrar: string;
  /**
   * Adónde se redirige si el demonio no acepta el token de una sesión viva (su 401): la página de la
   * sesión (/_/), no la de entrar. Entrar otra vez daría otro token igual, y la vuelta llevaría a esta
   * misma página: un bucle sin fin (el refresco de la vuelta no cuenta como redirección). Una ruta
   * propia, fija.
   */
  sesion: string;
  /** Cuánto se espera al demonio (ms). */
  plazoMs?: number;
  /** El cuerpo más grande que se acepta del demonio (bytes). */
  maxBytes?: number;
  /**
   * El registro de actividad (registro.ts): una «lectura» por cada página pedida al demonio con el
   * token de la persona, con su KB, el id del nodo (solo en una página de nodo) y el resultado. Nunca
   * la consulta ni el nombre de una etiqueta (es texto de quien escribe).
   */
  registro?: Registro;
  /**
   * La página de la clave de una KB (la del editor, si este servidor lo sirve: /_/editor/<kb>/clave,
   * ADR-0020). Con ella,
   * la 404 de una persona con sesión pero sin KB (sin vincular, o sin alta en ninguna: kb/query.my_kbs
   * vacía) dice dónde vincular su clave. La 404 sigue siendo la misma para lo que no existe y para lo
   * que no se puede leer: solo se dice lo que ya sabe la persona, que no tiene ninguna KB.
   */
  paginaClave?: (kb: string) => string;
  /** El origen de este servidor: el Origin con que pregunta kb/query.my_kbs (como la pasarela). */
  origen?: string;
}

/** Qué página es `r`, para el registro, y su objeto (el id del nodo, solo en la de un nodo). */
/**
 * Las páginas de un componente (sitio) se leen con el token de la persona: su nombre, que pone el
 * operador y tiene una forma exacta (rutas.ts), es su objeto. Los recursos (hoja, componente) van sin
 * token y no se anotan.
 */
function leida(r: Exclude<Ruta, { tipo: "hoja" | "componente" }>): {
  pagina: PaginaLeida;
  objeto: string | null;
} {
  switch (r.tipo) {
    case "pagina":
      return { pagina: "nodo", objeto: r.id };
    case "portada":
      return { pagina: "portada", objeto: null };
    case "etiquetas":
      return { pagina: "etiquetas", objeto: null };
    case "etiqueta":
      return { pagina: "etiqueta", objeto: null };
    case "explorador":
      return { pagina: "explorador", objeto: null };
    case "sitio":
      return { pagina: "sitio", objeto: r.nombre };
  }
}

/** Cuánto se espera al demonio, por omisión (OpcionesLector.plazoMs). */
export const PLAZO_DEMONIO_MS = 10_000;

/** Las de toda respuesta propia (la 404, la redirección, el 502): sin scripts ni estilos. */
const PROPIAS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "private, no-store",
  Vary: "Cookie",
};

/** La única 404 (html.ts): para lo que no existe, lo que no se puede leer y lo que no es una ruta. */
export { NO_EXISTE };
const NO_DISPONIBLE = paginaPropia("No disponible", "<p>Prueba dentro de un momento.</p>");

function enviar(
  req: IncomingMessage,
  res: ServerResponse,
  estado: number,
  cabeceras: Record<string, string>,
  cuerpo: Buffer,
): void {
  res.writeHead(estado, { ...cabeceras, "Content-Length": String(cuerpo.length) });
  res.end(req.method === "HEAD" ? undefined : cuerpo);
}

function propia(req: IncomingMessage, res: ServerResponse, estado: number, texto: string): void {
  enviar(
    req,
    res,
    estado,
    { ...PROPIAS, "Content-Type": "text/html; charset=utf-8" },
    Buffer.from(texto),
  );
}

const noExiste = (req: IncomingMessage, res: ServerResponse) => {
  propia(req, res, 404, NO_EXISTE);
};

/**
 * La página de la clave de la KB `kb` en el editor que sirve este servidor: la ruta de src/editor/rutas.ts
 * (ADR-0020; una prueba lo comprueba), aquí sin el código del navegador.
 */
export const paginaClaveDe = (kb: string): string => `/_/editor/${kb}/clave`;

/** La 404 con la pista de la clave (paginaClave), para `kb`, un kb-id (rutas.ts). */
export function noExisteConPista(paginaClave: (kb: string) => string, kb: string): string {
  const enlace = paginaClave(kb);
  return paginaPropia(
    "No existe",
    "<p>Esta página no existe, o no la puedes leer.</p>" +
      `<p>Si es tu primera vez: <a href="${escapar(enlace)}">vincula tu clave</a>. Sin ella, ` +
      "no tienes ninguna KB.</p>",
  );
}

/**
 * Si la persona no tiene ninguna KB (kb/query.my_kbs, con su token, da una lista vacía). Cualquier
 * otra cosa (un error, otra forma, el demonio que no contesta): no, y la 404 es la de siempre.
 */
async function sinNingunaKb(o: OpcionesLector, token: string): Promise<boolean> {
  try {
    const r = await fetch(new URL("/", o.demonio), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(o.origen === undefined ? {} : { Origin: o.origen }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "kb/query.my_kbs", params: {} }),
      redirect: "manual",
      signal: AbortSignal.timeout(o.plazoMs ?? PLAZO_DEMONIO_MS),
    });
    if (r.status !== 200) {
      // Sin leer su cuerpo, la conexión podría quedarse ocupada hasta que lo recoja el recolector.
      await r.body?.cancel();
      return false;
    }
    const j = (await r.json()) as { result?: { kbs?: unknown } };
    return Array.isArray(j.result?.kbs) && j.result.kbs.length === 0;
  } catch {
    return false;
  }
}
const fallo = (req: IncomingMessage, res: ServerResponse) => {
  propia(req, res, 502, NO_DISPONIBLE);
};

/**
 * Si un 403 es el de la puerta de grupo del demonio (oauth.rs, group_refusal): JSON con «error»:
 * «insufficient_scope» (el código de RFC 6750) y «kind»: «group_required». MAE fija la forma con una
 * prueba (daemon/src/oauth_tests.rs, the_group_refusal_body_is_a_pinned_contract, desde #988) y avisa
 * antes de cambiarla.
 */
export function esPuertaDeGrupo(cabeceras: Headers, cuerpo: Buffer): boolean {
  if (!/^application\/json\s*(?:;|$)/i.test(cabeceras.get("content-type") ?? "")) return false;
  try {
    const j = JSON.parse(cuerpo.toString("utf-8")) as unknown;
    if (typeof j !== "object" || j === null) return false;
    const o = j as Record<string, unknown>;
    return o["error"] === "insufficient_scope" && o["kind"] === "group_required";
  } catch {
    return false;
  }
}

/** Lo que contestó el demonio, o null si no contestó a tiempo o el cuerpo pasa del tope. */
async function pedir(
  o: OpcionesLector,
  url: URL,
  token: string | null,
  /** Con las cabeceras, en cuanto el demonio contesta (aunque luego el cuerpo no llegue entero). */
  alContestar?: (cabeceras: Headers) => void,
): Promise<{ estado: number; cabeceras: Headers; cuerpo: Buffer } | null> {
  let r: Response;
  try {
    r = await fetch(url, {
      // Ni cookies ni nada de la petición del navegador; el token, solo a las páginas.
      headers: token === null ? {} : { Authorization: `Bearer ${token}` },
      redirect: "manual",
      signal: AbortSignal.timeout(o.plazoMs ?? PLAZO_DEMONIO_MS),
    });
  } catch {
    return null;
  }
  alContestar?.(r.headers);
  const max = o.maxBytes ?? 8 * 1024 * 1024;
  const partes: Buffer[] = [];
  let total = 0;
  try {
    if (r.body !== null)
      for await (const p of r.body) {
        total += p.byteLength;
        if (total > max) {
          await r.body.cancel();
          return null;
        }
        partes.push(Buffer.from(p));
      }
  } catch {
    return null;
  }
  return { estado: r.status, cabeceras: r.headers, cuerpo: Buffer.concat(partes) };
}

/** Un recurso del sitio: una hoja o un guion, del demonio o de un componente (MAE #1013). */
type Recurso = Ruta & { tipo: "hoja" | "componente" };

/**
 * El tipo de un recurso del sitio, por su extensión (rutas.ts solo deja pasar .css y .js). El demonio
 * tiene que decir el mismo: un guion que llegara como otra cosa, o una hoja como guion, no se sirve
 * con el tipo que el nombre promete (sería código que el navegador ejecuta sin que el demonio lo diga).
 */
export function tipoDeRecurso(nombre: string): "text/css" | "text/javascript" {
  return nombre.endsWith(".js") ? "text/javascript" : "text/css";
}

/** El tipo que dice una cabecera Content-Type, sin sus parámetros y en minúsculas. */
function tipoDicho(cabeceras: Headers): string {
  return (cabeceras.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

/** Lo que dio el demonio para una hoja: su cuerpo, «no existe» o un fallo. */
type Hoja = { tipo: "ok"; cuerpo: Buffer } | { tipo: "no" } | { tipo: "fallo" };
/**
 * Las hojas ya pedidas, por servidor: la hoja es inmutable y va por su huella. Las de los componentes
 * van en la misma lista: su nombre empieza por «c-», que no es el de ninguna del demonio.
 */
const HOJAS = new WeakMap<OpcionesLector, Map<string, Promise<Hoja>>>();
const MAX_HOJAS = 8;
const MAX_BYTES_HOJA = 1024 * 1024;

/**
 * La hoja `r`, pedida al demonio una sola vez: las peticiones a la vez comparten la misma, y la que
 * salió bien se guarda (sin sesión, cualquiera puede pedirla; así no multiplica lo que se pide al
 * demonio). Un fallo o un «no existe» no se guardan.
 */
function pedirHoja(o: OpcionesLector, r: Recurso): Promise<Hoja> {
  let hojas = HOJAS.get(o);
  if (hojas === undefined) {
    hojas = new Map();
    HOJAS.set(o, hojas);
  }
  const ya = hojas.get(r.nombre);
  if (ya !== undefined) return ya;
  const p = pedir({ ...o, maxBytes: MAX_BYTES_HOJA }, urlAlDemonio(o.demonio, r), null).then(
    (d): Hoja => {
      if (d === null) return { tipo: "fallo" };
      if (d.estado === 404) return { tipo: "no" };
      if (d.estado !== 200 || !cabecerasFijadas(d.cabeceras, DE_HOJA)) return { tipo: "fallo" };
      if (tipoDicho(d.cabeceras) !== tipoDeRecurso(r.nombre)) return { tipo: "fallo" };
      return { tipo: "ok", cuerpo: d.cuerpo };
    },
  );
  if (hojas.size >= MAX_HOJAS) {
    const vieja = hojas.keys().next().value;
    if (vieja !== undefined) hojas.delete(vieja);
  }
  hojas.set(r.nombre, p);
  void p.then((h) => {
    if (h.tipo !== "ok") hojas.delete(r.nombre);
  });
  return p;
}

async function hoja(o: OpcionesLector, r: Recurso, req: IncomingMessage, res: ServerResponse) {
  const h = await pedirHoja(o, r);
  if (h.tipo === "fallo") {
    fallo(req, res);
    return;
  }
  if (h.tipo === "no") {
    noExiste(req, res);
    return;
  }
  enviar(
    req,
    res,
    200,
    {
      "Content-Security-Policy": DE_HOJA["content-security-policy"] ?? "",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": DE_HOJA["cache-control"] ?? "",
      "Content-Type": `${tipoDeRecurso(r.nombre)}; charset=utf-8`,
    },
    h.cuerpo,
  );
}

/**
 * La redirección a la entrada, sin sesión: con la página a la que se vuelve después, si es una página
 * del lector (bff/volver.ts: solo por su forma, sin preguntar al demonio si existe).
 */
function aEntrar(
  o: OpcionesLector,
  r: Ruta | null,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  const volver = r === null ? null : volverA(rutaDelLector(r));
  enviar(req, res, 302, { ...PROPIAS, Location: entrarDesde(o.entrar, volver) }, Buffer.alloc(0));
}

async function deLaPersona(
  o: OpcionesLector,
  r: Ruta | null,
  req: IncomingMessage,
  res: ServerResponse,
) {
  // Sin sesión, a entrar para toda ruta /kb/…, bien formada o no, sin preguntar al demonio (la de una
  // página bien formada, con su vuelta).
  const sesion = o.sesionDe(req);
  let token;
  try {
    token = sesion === null ? null : await sesion.token();
  } catch {
    // No se pudo renovar (el proveedor no contesta…): un fallo, como el del demonio. La sesión sigue,
    // y la renovación fallida ya está en el registro (sesiones.ts). No se pidió nada: ninguna lectura.
    fallo(req, res);
    return;
  }
  if (token === null) {
    aEntrar(o, r, req, res);
    return;
  }
  if (r === null || r.tipo === "hoja" || r.tipo === "componente") {
    noExiste(req, res);
    return;
  }
  /** Lo que contestó el demonio (su id de sesión): hasta que conteste, que no contestó. */
  let dicho: DichoDemonio = SIN_RESPUESTA;
  /** Al registro: lo que se pidió con el token de la persona, y cómo acabó. */
  const anotar = (resultado: Resultado, estado: number) => {
    o.registro?.anotar({
      evento: "lectura",
      req,
      sesion: sesion?.id ?? null,
      quien: sesion?.quien ?? null,
      kb: r.kb,
      ...leida(r),
      resultado,
      estado,
      demonio: dicho,
    });
  };
  const d = await pedir(o, urlAlDemonio(o.demonio, r), token, (c) => {
    dicho = dichoDemonio(c);
  });
  if (d === null) {
    fallo(req, res);
    anotar("error", 502);
    return;
  }
  // El token ya no vale para el demonio: a la página de la sesión (no a entrar: OpcionesLector.sesion).
  if (d.estado === 401) {
    enviar(req, res, 302, { ...PROPIAS, Location: o.sesion }, Buffer.alloc(0));
    anotar("denegado", 302);
    return;
  }
  // Toda negativa del demonio es una 404, y la nuestra: su cuerpo no pasa.
  /** La 404: con la pista de la clave si la persona no tiene ninguna KB (paginaClave). */
  const noExisteParaLaPersona = async (): Promise<void> => {
    if (o.paginaClave !== undefined && (await sinNingunaKb(o, token))) {
      propia(req, res, 404, noExisteConPista(o.paginaClave, r.kb));
      return;
    }
    noExiste(req, res);
  };
  if (d.estado === 404 && cabecerasFijadas(d.cabeceras, DE_PAGINA)) {
    await noExisteParaLaPersona();
    anotar("no_existe", 404);
    return;
  }
  // La puerta de grupo del demonio (oauth.allowed_groups) contesta antes de la ruta, con un 403
  // group_required y sin las cabeceras del sitio: también es una negativa, no un fallo. No dice nada
  // de la página (es la misma para todas), y su cuerpo tampoco pasa. Solo esa: otro 403 (un proxy mal
  // puesto delante del demonio, por ejemplo) sigue siendo un 502, que se ve como fallo.
  if (d.estado === 403 && esPuertaDeGrupo(d.cabeceras, d.cuerpo)) {
    await noExisteParaLaPersona();
    anotar("denegado", 404);
    return;
  }
  // Una página es HTML (mae_daemon site_response): otra cosa con las cabeceras de una página (la
  // sonda del portador, en JSON y con el principal, si un día las llevara) no se sirve como HTML. El
  // explorador (MAE #1007, site_json) es JSON, con las mismas cabeceras, y tiene que serlo de verdad.
  // La página de un componente (MAE #1013, component_document) es una página más: HTML.
  const tipo = r.tipo === "explorador" ? "application/json" : "text/html";
  if (
    d.estado !== 200 ||
    !cabecerasFijadas(d.cabeceras, DE_PAGINA) ||
    tipoDicho(d.cabeceras) !== tipo ||
    (tipo === "application/json" && !esJson(d.cuerpo))
  ) {
    fallo(req, res);
    anotar("error", 502);
    return;
  }
  enviar(
    req,
    res,
    200,
    {
      "Content-Security-Policy": DE_PAGINA["content-security-policy"] ?? "",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "Content-Type": `${tipo}; charset=utf-8`,
    },
    d.cuerpo,
  );
  anotar("ok", 200);
}

/** Si `cuerpo` es un objeto JSON (UTF-8 estricto, y que se lee entero): la forma del explorador. */
function esJson(cuerpo: Buffer): boolean {
  try {
    const v: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(cuerpo));
    return typeof v === "object" && v !== null && !Array.isArray(v);
  } catch {
    return false;
  }
}

export async function atenderLector(
  o: OpcionesLector,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    enviar(
      req,
      res,
      405,
      { ...PROPIAS, Allow: "GET, HEAD", "Content-Type": "text/html; charset=utf-8" },
      Buffer.from(NO_DISPONIBLE),
    );
    return;
  }
  const url = req.url ?? "";
  const r = leerRuta(url);
  if (r?.tipo === "hoja" || r?.tipo === "componente") {
    // La hoja, solo con GET; la de un componente, igual.
    if (req.method !== "GET") {
      enviar(
        req,
        res,
        405,
        { ...PROPIAS, Allow: "GET", "Content-Type": "text/html; charset=utf-8" },
        Buffer.from(NO_DISPONIBLE),
      );
      return;
    }
    await hoja(o, r, req, res);
    return;
  }
  if (url.startsWith("/kb/")) {
    await deLaPersona(o, r, req, res);
    return;
  }
  noExiste(req, res);
}

/** Comprueba las opciones al arrancar: lanza si no valen. */
export function comprobarLector(o: OpcionesLector): void {
  if (!RUTA_PROPIA.test(o.entrar) || o.entrar.includes("?"))
    throw new Error("entrar tiene que ser una ruta propia, sin consulta");
  if (!RUTA_PROPIA.test(o.sesion)) throw new Error("sesion tiene que ser una ruta propia");
  // Un origen, sin ruta: urlAlDemonio arma sobre el origen, y una ruta se perdería sin avisar.
  if (o.demonio.pathname !== "/" || o.demonio.search !== "" || o.demonio.hash !== "")
    throw new Error("el demonio es un origen, sin ruta, consulta ni ancla");
  urlAlDemonio(o.demonio, { tipo: "hoja", nombre: "palette-0000000000000000.css" });
}

/** El servidor HTTP del lector (sin escuchar: quien lo arranca elige dónde). */
export function crearLector(o: OpcionesLector): Server {
  comprobarLector(o);
  return createServer((req, res) => {
    atenderLector(o, req, res).catch((e: unknown) => {
      // Ni la ruta ni nada de la petición al registro: solo qué clase de fallo.
      console.error("lector:", e instanceof Error ? e.name : "error");
      if (!res.headersSent) fallo(req, res);
      else res.destroy();
    });
  });
}
