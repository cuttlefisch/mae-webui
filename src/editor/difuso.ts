// SPDX-License-Identifier: GPL-3.0-or-later
// La búsqueda difusa del buscador de nodos (ADR-0014, paso 3): sobre el título, los alias, las
// etiquetas y el ID de cada nodo del índice que ya tiene la página (ninguna petición al demonio por
// tecla). Sin dependencias: lo que hace falta es poco, y así se prueba entero aquí.
//
// Sin mayúsculas ni marcas diacríticas («camion» encuentra «Camión»; «nandu», «ñandú»), con la
// compatibilidad de Unicode («ﬁ» es «fi»). El orden, de mejor a peor:
//   0. el campo empieza por lo escrito;
//   1. lo escrito empieza una palabra del campo (o, con varias palabras, cada una empieza una);
//   2. lo escrito está dentro de una palabra (o cada palabra, en alguna parte);
//   3. las letras escritas están en el campo en ese orden, con huecos (la subsecuencia); las más
//      juntas, primero. El ID no entra aquí: con hexadecimales, casi todo casaría con algo.
// A igual nivel, el título antes que un alias, un alias antes que una etiqueta y una etiqueta antes
// que el ID; después, lo que casa antes en el campo (o más junto); y al final, el orden alfabético
// del título (en español) y el ID, para que el orden no dependa del de la lista.
//
// Rápido con miles de nodos: cada campo se prepara una vez por lista (se guarda mientras la lista
// sea la misma), con su forma normalizada, dónde empieza cada palabra y qué letras tiene (una
// máscara: un campo al que le falta una letra de la consulta no se mira más). Lo que se resalta
// (de dónde sale cada carácter normalizado en el original) se calcula solo para lo que se enseña.

/** Un nodo al que se puede enlazar: su ID y su título, y si los hay, sus alias y sus etiquetas. */
export interface NodoBuscable {
  id: string;
  titulo: string;
  alias?: readonly string[];
  etiquetas?: readonly string[];
}

/** Dónde casó: el campo del nodo, por orden de preferencia. */
export type Campo = "titulo" | "alias" | "etiqueta" | "id";
const PESO: Record<Campo, number> = { titulo: 0, alias: 1, etiqueta: 2, id: 3 };

/** Un texto preparado para buscar en él. */
export interface TextoPreparado {
  readonly original: string;
  /** Sin mayúsculas ni marcas, con la compatibilidad de Unicode; los espacios, « ». */
  readonly norma: string;
  /** Para cada unidad de `norma`, 1 si empieza una palabra (lo anterior no es letra ni cifra). */
  readonly inicio: Uint8Array;
  /** Las letras y cifras ASCII que tiene `norma` (ver `bit`). */
  readonly mascara: number;
}

/** Con el mapa al original, para resaltar. */
export interface TextoConMapa extends TextoPreparado {
  /** Para cada unidad de `norma`, dónde empieza y acaba en `original` (UTF-16, [desde, hasta)). */
  readonly desde: readonly number[];
  readonly hasta: readonly number[];
}

const MARCAS = /\p{M}/gu;
const LETRA_O_CIFRA = /^[\p{L}\p{N}]/u;
const ESPACIO = /^\s$/u;
const normalizados = new Map<string, string>();
const letras = new Map<number, boolean>();

/** Un punto de código normalizado: puede dar ninguno (una marca suelta) o varios. */
function normalizarUno(c: string): string {
  const n = c.charCodeAt(0);
  // ASCII: lo de casi siempre, sin pasar por normalize.
  if (c.length === 1 && n < 0x80) {
    if (n >= 0x41 && n <= 0x5a) return String.fromCharCode(n + 32);
    return (n >= 0x09 && n <= 0x0d) || n === 0x20 ? " " : c;
  }
  let r = normalizados.get(c);
  if (r === undefined) {
    r = ESPACIO.test(c) ? " " : c.toLowerCase().normalize("NFKD").replace(MARCAS, "");
    normalizados.set(c, r);
  }
  return r;
}

/** Si la unidad `k` de `s` es (o empieza) una letra o una cifra. */
function esLetraOCifra(s: string, k: number): boolean {
  const n = s.charCodeAt(k);
  if (n < 0x80) return (n >= 0x61 && n <= 0x7a) || (n >= 0x30 && n <= 0x39);
  const cp = s.codePointAt(k) ?? n;
  let r = letras.get(cp);
  if (r === undefined) {
    r = LETRA_O_CIFRA.test(String.fromCodePoint(cp));
    letras.set(cp, r);
  }
  return r;
}

/** El bit de una unidad normalizada en la máscara: a-z, los bits 0 a 25; 0-9, del 26 al 31 (dos
 * cifras pueden compartir uno: la máscara solo descarta, nunca da por bueno). Lo demás, ninguno. */
function bit(n: number): number {
  if (n >= 0x61 && n <= 0x7a) return 1 << (n - 0x61);
  if (n >= 0x30 && n <= 0x39) return 1 << (26 + ((n - 0x30) % 6));
  return 0;
}

function mascaraDe(s: string): number {
  let m = 0;
  for (let k = 0; k < s.length; k++) m |= bit(s.charCodeAt(k));
  return m;
}

/** Sin mayúsculas ni marcas diacríticas: «Página» y «pagina» son lo mismo para buscar. */
export function normalizar(s: string): string {
  let r = "";
  for (const c of s) r += normalizarUno(c);
  return r;
}

function marcarInicios(norma: string): Uint8Array {
  const inicio = new Uint8Array(norma.length);
  let anterior = false;
  for (let k = 0; k < norma.length; k++) {
    const aqui = esLetraOCifra(norma, k);
    inicio[k] = anterior ? 0 : 1;
    // La segunda mitad de un par sustituto sigue al carácter de su primera mitad.
    const n = norma.charCodeAt(k);
    if (n >= 0xd800 && n <= 0xdbff && k + 1 < norma.length) {
      k++;
      inicio[k] = 0;
    }
    anterior = aqui;
  }
  return inicio;
}

/** Un texto preparado para buscar (sin el mapa al original). */
export function preparar(original: string): TextoPreparado {
  const norma = normalizar(original);
  return { original, norma, inicio: marcarInicios(norma), mascara: mascaraDe(norma) };
}

/** Un texto preparado con el mapa al original: la misma `norma` que `preparar`. */
export function prepararConMapa(original: string): TextoConMapa {
  let norma = "";
  const desde: number[] = [];
  const hasta: number[] = [];
  let i = 0;
  for (const c of original) {
    const n = normalizarUno(c);
    const fin = i + c.length;
    if (n === "") {
      // Una marca suelta (la tilde de una «n» escrita aparte) va con el carácter de antes, que se
      // resalta entero.
      const ultimo = hasta[hasta.length - 1];
      for (let k = hasta.length - 1; k >= 0 && hasta[k] === ultimo; k--) hasta[k] = fin;
    } else {
      for (let k = 0; k < n.length; k++) {
        desde.push(i);
        hasta.push(fin);
      }
      norma += n;
    }
    i = fin;
  }
  return {
    original,
    norma,
    inicio: marcarInicios(norma),
    mascara: mascaraDe(norma),
    desde,
    hasta,
  };
}

/** Cómo casa una consulta con un campo: el nivel (0, el mejor) y los puntos dentro del nivel
 * (menos, mejor); con `posiciones`, también las unidades casadas de `norma`. */
export interface Casa {
  nivel: number;
  puntos: number;
  posiciones?: number[];
}

/** Una consulta lista para casar: normalizada, sus palabras, y la máscara de sus letras. */
export interface Consulta {
  q: string;
  palabras: readonly string[];
  mascara: number;
}

export function consulta(texto: string): Consulta {
  const palabras = normalizar(texto).split(" ").filter(Boolean);
  const q = palabras.join(" ");
  return { q, palabras, mascara: mascaraDe(q) };
}

const rango = (desde: number, largo: number) => Array.from({ length: largo }, (_, k) => desde + k);

/** La primera vez que `q` está en `t` empezando una palabra, o -1. */
function alInicioDePalabra(t: TextoPreparado, q: string): number {
  for (let i = t.norma.indexOf(q); i >= 0; i = t.norma.indexOf(q, i + 1)) {
    if (t.inicio[i] === 1) return i;
  }
  return -1;
}

/** Dónde acaba la primera vez que están las letras de `q` en `n`, en orden, o -1. */
function finDeSubsecuencia(n: string, q: string): number {
  let j = 0;
  for (let i = 0; i < n.length; i++) {
    if (n.charCodeAt(i) === q.charCodeAt(j) && ++j === q.length) return i;
  }
  return -1;
}

/** Desde `fin` hacia atrás: la ventana más corta que acaba ahí. Sus posiciones, en orden. */
function ventanaHastaFin(n: string, q: string, fin: number): number[] {
  const posiciones: number[] = [];
  let j = q.length - 1;
  for (let i = fin; i >= 0 && j >= 0; i--) {
    if (n.charCodeAt(i) === q.charCodeAt(j)) {
      posiciones.push(i);
      j--;
    }
  }
  return posiciones.reverse();
}

/** Cómo casa la consulta `c` con `t`, o null. Con `subsecuencia` false, el nivel 3 no se mira. */
export function casar(
  t: TextoPreparado,
  c: Consulta,
  opciones: { subsecuencia?: boolean; posiciones?: boolean } = {},
): Casa | null {
  const { q, palabras } = c;
  if (q === "" || (c.mascara & ~t.mascara) !== 0) return null;
  const con = opciones.posiciones === true;
  const conPalabras = (nivel: number, en: readonly number[]): Casa => ({
    nivel,
    puntos: Math.max(...en),
    ...(con ? { posiciones: en.flatMap((k, n) => rango(k, palabras[n]?.length ?? 0)) } : {}),
  });
  if (t.norma.startsWith(q)) {
    return { nivel: 0, puntos: 0, ...(con ? { posiciones: rango(0, q.length) } : {}) };
  }
  const i = alInicioDePalabra(t, q);
  if (i >= 0) return { nivel: 1, puntos: i, ...(con ? { posiciones: rango(i, q.length) } : {}) };
  if (palabras.length > 1) {
    const en = palabras.map((p) => alInicioDePalabra(t, p));
    if (en.every((k) => k >= 0)) return conPalabras(1, en);
  }
  const dentro = t.norma.indexOf(q);
  if (dentro >= 0) {
    return { nivel: 2, puntos: dentro, ...(con ? { posiciones: rango(dentro, q.length) } : {}) };
  }
  if (palabras.length > 1) {
    const en = palabras.map((p) => t.norma.indexOf(p));
    if (en.every((k) => k >= 0)) return conPalabras(2, en);
  }
  if (opciones.subsecuencia === false) return null;
  const letrasSeguidas = palabras.join("");
  const fin = finDeSubsecuencia(t.norma, letrasSeguidas);
  if (fin < 0) return null;
  const posiciones = ventanaHastaFin(t.norma, letrasSeguidas, fin);
  const primera = posiciones[0] ?? 0;
  return { nivel: 3, puntos: fin - primera, ...(con ? { posiciones } : {}) };
}

/** Las posiciones casadas (en `norma`) como tramos del original, ordenados y sin solaparse. */
export function tramos(t: TextoConMapa, posiciones: readonly number[]): [number, number][] {
  const r: [number, number][] = [];
  for (const p of [...new Set(posiciones)].sort((a, b) => a - b)) {
    const desde = t.desde[p];
    const hasta = t.hasta[p];
    if (desde === undefined || hasta === undefined) continue;
    const ultimo = r[r.length - 1];
    if (ultimo && desde <= ultimo[1]) ultimo[1] = Math.max(ultimo[1], hasta);
    else r.push([desde, hasta]);
  }
  return r;
}

/** Los nodos de una lista con sus campos preparados, en orden alfabético. */
interface ListaPreparada<N extends NodoBuscable> {
  /** Los nodos en orden alfabético (el título en español; a igual título, el ID). */
  nodos: N[];
  /** Los campos de cada nodo (en el mismo orden), el título primero y el ID el último. */
  campos: { campo: Campo; texto: TextoPreparado }[][];
  /** La unión de las máscaras de los campos de cada nodo. */
  mascaras: Int32Array;
}

const colacion = new Intl.Collator("es", { sensitivity: "base", numeric: true });
const preparadas = new WeakMap<readonly NodoBuscable[], ListaPreparada<NodoBuscable>>();
let preparaciones = 0;

/** Cuántas listas se han preparado hasta ahora (las pruebas miran que una se prepare una vez). */
export const listasPreparadas = (): number => preparaciones;

/** Los nodos preparados para buscar, una vez por lista. */
function prepararLista<N extends NodoBuscable>(lista: readonly N[]): ListaPreparada<N> {
  const hecha = preparadas.get(lista) as ListaPreparada<N> | undefined;
  if (hecha) return hecha;
  const nodos = [...lista].sort(
    (a, b) => colacion.compare(a.titulo, b.titulo) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const campos = nodos.map((nodo) => [
    { campo: "titulo" as const, texto: preparar(nodo.titulo) },
    ...(nodo.alias ?? []).map((a) => ({ campo: "alias" as const, texto: preparar(a) })),
    ...(nodo.etiquetas ?? []).map((e) => ({ campo: "etiqueta" as const, texto: preparar(e) })),
    { campo: "id" as const, texto: preparar(nodo.id) },
  ]);
  const mascaras = Int32Array.from(campos, (cs) => cs.reduce((m, c) => m | c.texto.mascara, 0));
  const preparada = { nodos, campos, mascaras };
  preparaciones++;
  preparadas.set(lista, preparada);
  return preparada;
}

/** Un nodo encontrado: dónde casó y qué resaltar de ese campo. */
export interface Encontrado<N extends NodoBuscable = NodoBuscable> {
  nodo: N;
  /** El campo que casó (sin consulta, el título). */
  campo: Campo;
  /** El texto de ese campo, tal cual. */
  texto: string;
  /** Lo que se resalta de `texto`: tramos [desde, hasta) en UTF-16. */
  resaltar: [number, number][];
}

/** Cuánto cabe de cada parte en la clave de orden (ver buscarNodos). */
const PUNTOS = 2 ** 16;
const NODOS = 2 ** 22;

/** Los nodos que casan con `texto`, los mejores primero, hasta `maximo`. */
export function buscarNodos<N extends NodoBuscable>(
  lista: readonly N[],
  texto: string,
  maximo = 20,
): Encontrado<N>[] {
  const { nodos, campos, mascaras } = prepararLista(lista);
  const c = consulta(texto);
  if (c.q === "") {
    return nodos
      .slice(0, maximo)
      .map((nodo) => ({ nodo, campo: "titulo", texto: nodo.titulo, resaltar: [] }));
  }
  // Una clave numérica por nodo que casa: nivel, campo, puntos y lugar alfabético, en ese orden.
  // Cabe en un double sin perder nada (4·4·2^16·2^22 < 2^53); ordenarlas es ordenar los nodos.
  const claves: number[] = [];
  const elegido: number[] = [];
  for (let k = 0; k < nodos.length && k < NODOS; k++) {
    if ((c.mascara & ~(mascaras[k] ?? 0)) !== 0) continue;
    let mejor = Infinity;
    let cual = -1;
    const cs = campos[k] ?? [];
    for (let f = 0; f < cs.length; f++) {
      const cf = cs[f];
      if (!cf) continue;
      const casa = casar(cf.texto, c, { subsecuencia: cf.campo !== "id" });
      if (!casa) continue;
      const clave =
        ((casa.nivel * 4 + PESO[cf.campo]) * PUNTOS + Math.min(casa.puntos, PUNTOS - 1)) * NODOS +
        k;
      if (clave < mejor) {
        mejor = clave;
        cual = f;
      }
    }
    if (cual >= 0) {
      claves.push(mejor);
      elegido[k] = cual;
    }
  }
  return Float64Array.from(claves)
    .sort()
    .subarray(0, maximo)
    .reduce<Encontrado<N>[]>((r, clave) => {
      const k = clave % NODOS;
      const nodo = nodos[k];
      const f = campos[k]?.[elegido[k] ?? 0];
      if (!nodo || !f) return r;
      const conMapa = prepararConMapa(f.texto.original);
      const casa = casar(conMapa, c, { subsecuencia: f.campo !== "id", posiciones: true });
      r.push({
        nodo,
        campo: f.campo,
        texto: f.texto.original,
        resaltar: tramos(conMapa, casa?.posiciones ?? []),
      });
      return r;
    }, []);
}
