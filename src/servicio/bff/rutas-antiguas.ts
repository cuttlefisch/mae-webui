// SPDX-License-Identifier: GPL-3.0-or-later
// El mapa de las rutas por nombre del sitio de antes (MAE_WEB_RUTAS_ANTIGUAS):
// las URL que Quartz daba a cada página por su fichero (/<carpeta>/<página>) y las de antes de mover o
// renombrar una, cada una con la página (o el apartado) que es hoy. Se genera una vez a partir
// del sitio anterior y se revisa antes de ponerlo; aquí solo se lee.
//
// La forma, schema 1:
//   {"schema": 1, "rutas": {"/carpeta/página": {"kb": "<kb-id>", "id": "<id>"}, …}}
// - cada ruta, descodificada (como la escribe Quartz), empieza por «/», sin «//», sin «.» ni «..» como
//   tramo, sin «?» ni «#», sin controles ni marcas de dirección, y no es de este servidor (/, /kb/…,
//   /_/…, /site-assets/…);
// - cada destino es una página del lector (leerRuta: el mismo kb-id y el mismo id que admite);
// - otro schema, otra clave arriba o en un destino, un duplicado o un tamaño fuera de los topes: no
//   arranca (lo que no se entiende no se adivina).
// Puro: el texto entra y el mapa (ruta descodificada → ruta del lector) sale.
import { descodificar, leerRuta, rutaDelLector } from "./rutas.ts";

/** Lo más que se lee del fichero: un sitio de miles de páginas, con su historia, cabe de sobra. */
export const MAPA_MAX_BYTES = 16 * 1024 * 1024;
/** Lo más de rutas: más es una errata (un fichero que no es este). */
export const MAPA_MAX_RUTAS = 200_000;
/** Lo más que mide una ruta, en bytes. */
const RUTA_MAX_BYTES = 2048;
/** Lo que no puede llevar una ruta: controles, espacios de Unicode salvo el espacio, los de dirección. */
const FUERA_DE_RUTA = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF?#\\]/u;
/** Los primeros tramos de este servidor. */
const PROPIOS: ReadonlySet<string> = new Set(["", "kb", "_", "site-assets"]);

export class MapaInvalido extends Error {
  readonly problemas: readonly string[];
  constructor(problemas: readonly string[]) {
    super(`el mapa de rutas antiguas no vale: ${problemas.slice(0, 5).join("; ")}`);
    this.name = "MapaInvalido";
    this.problemas = problemas;
  }
}

/** Un destino del mapa: la KB y el id (de una página o de un apartado). */
export interface DestinoAntiguo {
  kb: string;
  id: string;
}

/** El mapa leído: cada ruta (descodificada) con su destino y la ruta del lector que le toca. */
export interface MapaAntiguas {
  readonly rutas: ReadonlyMap<string, { destino: DestinoAntiguo; lector: string }>;
}

const esObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Si `ruta` puede ser una del mapa (descodificada). */
export function esRutaAntigua(ruta: string): boolean {
  if (!ruta.startsWith("/") || ruta === "/") return false;
  if (Buffer.byteLength(ruta, "utf8") > RUTA_MAX_BYTES || FUERA_DE_RUTA.test(ruta)) return false;
  const tramos = ruta.slice(1).split("/");
  if (PROPIOS.has(tramos[0] ?? "")) return false;
  // Solo el último puede ir vacío (la barra del final de una carpeta).
  return tramos.every((t, i) => (t !== "" || i === tramos.length - 1) && t !== "." && t !== "..");
}

/** Lee el mapa de `texto` (el fichero entero, UTF-8). Lo que no vale, MapaInvalido con cada problema. */
export function leerMapaAntiguas(texto: string): MapaAntiguas {
  if (Buffer.byteLength(texto, "utf8") > MAPA_MAX_BYTES)
    throw new MapaInvalido([`más de ${String(MAPA_MAX_BYTES)} bytes`]);
  let v: unknown;
  try {
    v = JSON.parse(texto);
  } catch {
    throw new MapaInvalido(["no es JSON"]);
  }
  if (!esObj(v)) throw new MapaInvalido(["no es un objeto"]);
  const extra = Object.keys(v).filter((k) => k !== "schema" && k !== "rutas");
  if (extra.length > 0)
    throw new MapaInvalido([`claves que no son del schema 1: ${extra.join(", ")}`]);
  if (v["schema"] !== 1) throw new MapaInvalido(["schema: solo 1"]);
  const rutas = v["rutas"];
  if (!esObj(rutas)) throw new MapaInvalido(["rutas: no es un objeto"]);
  const entradas = Object.entries(rutas);
  if (entradas.length > MAPA_MAX_RUTAS)
    throw new MapaInvalido([`más de ${String(MAPA_MAX_RUTAS)} rutas`]);
  const problemas: string[] = [];
  const out = new Map<string, { destino: DestinoAntiguo; lector: string }>();
  for (const [ruta, d] of entradas) {
    const nombre = JSON.stringify(ruta);
    if (!esRutaAntigua(ruta)) {
      problemas.push(`${nombre}: no es una ruta del sitio de antes`);
      continue;
    }
    if (
      !esObj(d) ||
      Object.keys(d).length !== 2 ||
      typeof d["kb"] !== "string" ||
      typeof d["id"] !== "string"
    ) {
      problemas.push(`${nombre}: el destino es {"kb", "id"}, nada más`);
      continue;
    }
    const kb = d["kb"];
    const id = d["id"];
    const r = leerRuta(`/kb/${encodeURIComponent(kb)}/${encodeURIComponent(id)}`);
    if (r?.tipo !== "pagina" || r.kb !== kb || r.id !== id) {
      problemas.push(`${nombre}: el destino no es una página del lector`);
      continue;
    }
    out.set(ruta, { destino: { kb, id }, lector: rutaDelLector(r) });
  }
  // JSON.parse se queda con la última de dos claves iguales: un duplicado no se ve en las entradas.
  if (problemas.length === 0 && contarRutas(texto) !== entradas.length)
    problemas.push("rutas: una ruta repetida");
  if (problemas.length > 0) throw new MapaInvalido(problemas);
  return { rutas: out };
}

/**
 * Cuántas rutas tiene el texto: las claves del segundo nivel (las de «rutas»; arriba solo hay «schema»
 * y «rutas», ya comprobadas), contadas en el texto, repetidas incluidas. JSON.parse se queda con la
 * última de dos claves iguales sin decirlo, y su reviver ve ya el objeto sin ellas. El texto ya es JSON
 * válido (lo leyó JSON.parse): basta con seguir las cadenas, sus escapes y la profundidad.
 */
function contarRutas(texto: string): number {
  let n = 0;
  let profundidad = 0;
  let k = 0;
  while (k < texto.length) {
    const c = texto[k];
    if (c === '"') {
      let fin = k + 1;
      while (fin < texto.length && texto[fin] !== '"') fin += texto[fin] === "\\" ? 2 : 1;
      // Una clave: lo siguiente que no es espacio es «:».
      let t = fin + 1;
      while (t < texto.length && /\s/.test(texto[t] ?? "")) t++;
      if (profundidad === 2 && texto[t] === ":") n++;
      k = fin + 1;
      continue;
    }
    if (c === "{" || c === "[") profundidad++;
    else if (c === "}" || c === "]") profundidad--;
    k++;
  }
  return n;
}

/**
 * La ruta del lector de una petición (`url`: ruta y consulta en crudo) si está en el mapa; si no, null.
 * Cada tramo se descodifica una vez (descodificar, la del lector); uno que no es UTF-8, o que dentro
 * lleva una «/», no está en ningún mapa.
 */
export function buscarEnMapa(mapa: MapaAntiguas, url: string): string | null {
  const cruda = url.split("?")[0]?.split("#")[0] ?? "";
  if (!cruda.startsWith("/")) return null;
  const tramos: string[] = [];
  for (const t of cruda.slice(1).split("/")) {
    if (t === "") {
      tramos.push("");
      continue;
    }
    const d = descodificar(t);
    if (d === null || d.includes("/")) return null;
    tramos.push(d);
  }
  return mapa.rutas.get(`/${tramos.join("/")}`)?.lector ?? null;
}

/** Los :ID: de un texto org: el de la página (su cajón de arriba) y los de sus apartados. */
export function idsDeOrg(texto: string): string[] {
  return [...texto.matchAll(/^[ \t]*:ID:[ \t]+(\S+)[ \t]*$/gim)].map((m) => m[1] ?? "");
}

/** Lo que no cuadra de un mapa con la KB que sale del repositorio de publicación. */
export interface Comprobacion {
  /** Las rutas cuyo destino es de otra KB que la del repositorio. */
  otraKb: [ruta: string, kb: string][];
  /** Las rutas cuyo id no está en el repositorio (ni de una página ni de un apartado). */
  sinId: [ruta: string, id: string][];
}

/**
 * Compara `mapa` con `kb` (la KB que siembra el repositorio de publicación: uno alimenta una) y con
 * `ids`, todos los :ID: de sus ficheros org: lo que es la KB, página y apartados, tal cual la resuelve
 * kb/query.get.
 */
export function comprobarMapa(
  mapa: MapaAntiguas,
  kb: string,
  ids: ReadonlySet<string>,
): Comprobacion {
  const out: Comprobacion = { otraKb: [], sinId: [] };
  for (const [ruta, { destino }] of mapa.rutas) {
    if (destino.kb !== kb) out.otraKb.push([ruta, destino.kb]);
    else if (!ids.has(destino.id)) out.sinId.push([ruta, destino.id]);
  }
  return out;
}
