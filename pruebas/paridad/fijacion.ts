// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que la batería de paridad espera de un sitio, leído de la fijación (su bundle/ y su site.yaml):
// los ID de fichero y de sección con su título, las etiquetas válidas, las carpetas, el historial de
// rutas. Funciones puras, con sus pruebas unitarias (pruebas/unidad/paridad-fijacion.test.ts); la
// batería (salida.spec.ts) solo pide páginas y las compara con esto.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export interface Nodo {
  id: string;
  /** La ruta del fichero en el bundle, con «/» y con .org. */
  archivo: string;
  /** El título del fichero, o el texto del encabezado de la sección. */
  titulo: string;
  seccion: boolean;
  /** El texto de la sección (hasta el siguiente encabezado), o "" para el nodo de fichero. */
  cuerpo: string;
}

export interface Pagina {
  id: string;
  archivo: string;
  titulo: string;
  /** Las etiquetas válidas de #+filetags (P-73). */
  etiquetas: string[];
  /** Las de #+filetags que no son etiquetas (una ruta, marcado). */
  noEtiquetas: string[];
  /** Los ID a los que enlaza ([[id:…]]), fuera de los bloques de código, sin repetir. */
  destinos: string[];
  /** El texto de org entero. */
  texto: string;
  /** :UPDATED: si es un día que existe (AAAA-MM-DD), o null si falta o está mal (P-75, P-163). */
  actualizada: string | null;
  /** El cajón de fichero (el de antes del primer encabezado): cada clave en mayúsculas, con su valor. */
  propiedades: Record<string, string>;
}

/**
 * El cajón de propiedades de fichero de un texto de org: el primer :PROPERTIES:…:END: antes del primer
 * encabezado. Las claves, en mayúsculas (org no distingue); los valores, sin espacios a los lados; una
 * clave repetida se queda con el último. Sin cajón (o sin cerrar), {}.
 */
export function propiedadesDeFichero(texto: string): Record<string, string> {
  const out: Record<string, string> = {};
  let dentro = false;
  for (const l of texto.split("\n")) {
    if (/^\*+\s/.test(l)) break;
    if (!dentro) {
      if (/^\s*:PROPERTIES:\s*$/i.test(l)) dentro = true;
      continue;
    }
    if (/^\s*:END:\s*$/i.test(l)) return out;
    const m = /^\s*:([^:\s]+):(?:\s+(.*?))?\s*$/.exec(l);
    if (m?.[1]) out[m[1].toUpperCase()] = m[2] ?? "";
  }
  return {};
}

/** Una etiqueta de org: letras, cifras y «_ @ # %» (P-73). */
export const ETIQUETA = /^[\p{L}\p{N}_@#%]+$/u;

/** Los nodos de un fichero de org: el de fichero (el cajón de antes del primer encabezado) y los de sección. */
export function nodosDe(archivo: string, texto: string): { pagina: Pagina | null; nodos: Nodo[] } {
  const lineas = texto.split("\n");
  const nodos: Nodo[] = [];
  let encabezado: string | null = null;
  let idFichero: string | null = null;
  // La sección abierta (la última con ID), para ir juntando su cuerpo.
  let abierta: Nodo | null = null;
  for (const l of lineas) {
    const h = /^\*+\s+(.*?)\s*$/.exec(l);
    if (h) {
      encabezado = (h[1] ?? "").replace(/\s+:[\w@#%:]+:$/u, "");
      abierta = null;
      continue;
    }
    const m = /^\s*:ID:\s+(\S+)\s*$/.exec(l);
    if (!m?.[1]) {
      if (abierta && !/^\s*:[A-Z_]+:/.test(l)) abierta.cuerpo += `${l}\n`;
      continue;
    }
    if (encabezado === null) idFichero ??= m[1];
    else {
      abierta = { id: m[1], archivo, titulo: encabezado, seccion: true, cuerpo: "" };
      nodos.push(abierta);
    }
  }
  if (idFichero === null) return { pagina: null, nodos };
  const titulo = /^#\+title:\s*(.*?)\s*$/im.exec(texto)?.[1] ?? "";
  const crudas = (/^#\+filetags:\s*(.*?)\s*$/im.exec(texto)?.[1] ?? "")
    .split(":")
    .filter((t) => t !== "");
  const pagina: Pagina = {
    id: idFichero,
    archivo,
    titulo,
    etiquetas: crudas.filter((t) => ETIQUETA.test(t)),
    noEtiquetas: crudas.filter((t) => !ETIQUETA.test(t)),
    destinos: destinosDe(texto),
    texto,
    actualizada: diaValido(/^\s*:UPDATED:\s*(.*?)\s*$/m.exec(texto)?.[1] ?? ""),
    propiedades: propiedadesDeFichero(texto),
  };
  return {
    pagina,
    nodos: [{ id: idFichero, archivo, titulo, seccion: false, cuerpo: "" }, ...nodos],
  };
}

/**
 * Los bloques #+begin_src de un texto de org, en orden: su lengua ("" si no la declara) y su texto
 * exacto (tabuladores y espacios finales incluidos, sin el salto de la última línea), con el escape
 * de org deshecho (una línea que empieza por «,*» o «,#+» lleva esa coma de más).
 */
export function bloquesDe(texto: string): { lengua: string; texto: string }[] {
  const out: { lengua: string; texto: string }[] = [];
  const lineas = texto.split("\n");
  for (let i = 0; i < lineas.length; i++) {
    const m = /^[ \t]*#\+begin_src(?:[ \t]+(\S+))?.*$/i.exec(lineas[i] ?? "");
    if (!m) continue;
    const cuerpo: string[] = [];
    for (i++; i < lineas.length && !/^[ \t]*#\+end_src\b/i.test(lineas[i] ?? ""); i++)
      cuerpo.push((lineas[i] ?? "").replace(/^([ \t]*),(\*|#\+)/, "$1$2"));
    out.push({ lengua: m[1] ?? "", texto: cuerpo.join("\n") });
  }
  return out;
}

/** `t` si es un día que existe, en AAAA-MM-DD; si no, null. */
export function diaValido(t: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === t ? t : null;
}

/**
 * El orden de un canal (P-75): por :UPDATED:, de la más reciente a la más vieja; las que no tienen
 * fecha válida, al final (en el orden de entrada). Devuelve los ID.
 */
export function ordenDelCanal(paginas: Pick<Pagina, "id" | "actualizada">[]): string[] {
  const con = paginas.filter((p) => p.actualizada !== null);
  const sin = paginas.filter((p) => p.actualizada === null);
  con.sort((a, b) => (b.actualizada ?? "").localeCompare(a.actualizada ?? ""));
  return [...con, ...sin].map((p) => p.id);
}

/**
 * Los ID de los enlaces [[id:…]] de un texto de org, sin los de los bloques de código, de ejemplo y
 * de exportación (texto literal). Los de un bloque especial (#+begin_note…) sí son enlaces.
 */
export function destinosDe(texto: string): string[] {
  const fuera = texto.replace(
    /^[ \t]*#\+begin_(src|example|export)\b[^\n]*\n[\s\S]*?^[ \t]*#\+end_\1[^\n]*$/gim,
    "",
  );
  return [...new Set([...fuera.matchAll(/\[\[id:([^\]\s]+)\]/g)].map((m) => m[1] ?? ""))];
}

/**
 * Las palabras de `texto` (de 6 letras o más, en minúsculas) que no salen en ningún otro de `otros`:
 * lo que una búsqueda tiene que encontrar en un solo sitio (P-32, P-34). Ordenadas, para que la
 * elección sea siempre la misma.
 */
export function palabrasUnicas(texto: string, otros: string[]): string[] {
  const palabras = (t: string) => new Set(t.toLowerCase().match(/\p{L}{6,}/gu) ?? []);
  const fuera = new Set(otros.flatMap((o) => [...palabras(o)]));
  return [...palabras(texto)].filter((w) => !fuera.has(w)).sort();
}

/** Las páginas que enlazan a la página `id`, a ella o a una de sus secciones (sin ella misma), con su título. */
export function entrantes(f: Pick<Fijacion, "paginas" | "nodos">, id: string): string[] {
  const archivo = f.paginas.find((p) => p.id === id)?.archivo;
  const suyos = new Set(f.nodos.filter((n) => n.archivo === archivo).map((n) => n.id));
  return f.paginas
    .filter((p) => p.id !== id && p.destinos.some((d) => suyos.has(d)))
    .map((p) => p.titulo)
    .sort();
}

/** El destino de un `<meta http-equiv=refresh>`: su retraso y su URL, o null si no tiene URL. */
export function refresco(content: string): { retraso: number; url: string } | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*[;,]\s*url\s*=\s*(['"]?)(.*?)\2\s*$/i.exec(content);
  if (!m?.[1] || m[3] === undefined || m[3] === "") return null;
  return { retraso: Number(m[1]), url: m[3] };
}

/** Si una URL de un atributo es relativa (ni esquema, ni «//», ni «/»). */
export function esRelativa(url: string): boolean {
  return !/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("/");
}

/** Una ruta del historial que puede ser un nombre de fichero (P-08). */
export function rutaSegura(ruta: string): boolean {
  if (ruta === "" || ruta.includes("\\")) return false;
  return ruta.split("/").every((s) => s !== "" && s !== ".." && !s.startsWith("."));
}

export interface Fijacion {
  paginas: Pagina[];
  nodos: Nodo[];
  /** Cada carpeta del bundle (con «/»; "" la raíz) con sus páginas y sus subcarpetas. */
  carpetas: Map<string, { paginas: string[]; subcarpetas: string[] }>;
  historial: Record<string, string>;
  sitio: { locale?: string; title?: string; kb_id?: string; hidden_namespaces?: string[] };
}

/** Lee la fijación de `dir` (el repositorio de la fijación). */
export function leerFijacion(dir: string): Fijacion {
  const raiz = join(dir, "bundle");
  const paginas: Pagina[] = [];
  const nodos: Nodo[] = [];
  const carpetas: Fijacion["carpetas"] = new Map();
  const carpeta = (c: string) => {
    let v = carpetas.get(c);
    if (!v) carpetas.set(c, (v = { paginas: [], subcarpetas: [] }));
    return v;
  };
  const recorrer = (d: string): void => {
    const aqui = relative(raiz, d).split(sep).join("/");
    carpeta(aqui);
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const f = join(d, e.name);
      if (e.isDirectory()) {
        carpeta(aqui).subcarpetas.push(e.name);
        recorrer(f);
      } else if (e.name.endsWith(".org")) {
        const archivo = relative(raiz, f).split(sep).join("/");
        const r = nodosDe(archivo, readFileSync(f, "utf8"));
        if (r.pagina) {
          paginas.push(r.pagina);
          carpeta(aqui).paginas.push(r.pagina.id);
        }
        nodos.push(...r.nodos);
      }
    }
  };
  recorrer(raiz);
  const historial = (
    JSON.parse(readFileSync(join(dir, "data", "route-history.json"), "utf8")) as {
      routes: Record<string, string>;
    }
  ).routes;
  return { paginas, nodos, carpetas, historial, sitio: leerSitio(join(dir, "site.yaml")) };
}

/** Las claves de primer nivel de site.yaml que se usan aquí (texto y listas en línea; sin dependencias). */
export function leerSitio(fichero: string): Fijacion["sitio"] {
  const s: Record<string, string | string[]> = {};
  for (const l of readFileSync(fichero, "utf8").split("\n")) {
    const m = /^([a-z_]+):\s*(.*?)\s*$/.exec(l);
    if (!m?.[1] || m[2] === undefined || m[2] === "") continue;
    const v = m[2];
    s[m[1]] = v.startsWith("[")
      ? v
          .slice(1, -1)
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean)
      : v;
  }
  const r: Fijacion["sitio"] = {};
  for (const k of ["locale", "title", "kb_id"] as const) {
    const v = s[k];
    if (typeof v === "string") r[k] = v;
  }
  const ns = s["hidden_namespaces"];
  if (Array.isArray(ns)) r.hidden_namespaces = ns;
  return r;
}
