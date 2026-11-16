// SPDX-License-Identifier: GPL-3.0-or-later
// Las órdenes de formato (ADR-0014, paso 3): negrita, cursiva, nivel de encabezado, lista y
// casilla. Escriben marcado org en el texto, como si se tecleara: el texto sigue siendo la verdad,
// y deshacer, copiar y la coedición son los de siempre. Solo con el formato a la vista: con
// el modo quitado devuelven false y la tecla sigue a CodeMirror (quien elige el texto plano sabe
// org). Tampoco en solo lectura.
//
// Quitar un énfasis usa las posiciones de mae-org (los elementos del modo). El prefijo de una línea
// (las estrellas de un encabezado, la viñeta de una lista) es lo único que se mira en el texto: es
// la definición de org, de una sola línea, y las pruebas la comparan con lo que da mae-org.
import {
  EditorSelection,
  type Extension,
  Prec,
  type ChangeSpec,
  type EditorState,
  type StateCommand,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { cambioCasilla, estadoFormato } from "./formato-cm.ts";

/** Los énfasis que tienen orden, con su marcador. */
export const MARCAS = { negrita: "*", cursiva: "/" } as const;
export type EnfasisConOrden = keyof typeof MARCAS;

export function puede(state: EditorState): boolean {
  return estadoFormato(state)?.activo === true && !state.readOnly;
}

/**
 * Pone o quita un énfasis en cada rango de la selección. Si el rango está dentro de un énfasis de
 * esa clase (según mae-org), se le quitan sus dos marcadores. Si no, se envuelve lo seleccionado sin
 * los espacios de los bordes (org no admite un marcador junto a un espacio); sin selección, se
 * escriben los dos marcadores con el cursor en medio. Un rango de varias líneas no se toca.
 */
export function alternarEnfasis(clase: EnfasisConOrden): StateCommand {
  const marca = MARCAS[clase];
  return ({ state, dispatch }) => {
    if (!puede(state)) return false;
    const elementos = estadoFormato(state)?.elementos ?? [];
    const tr = state.changeByRange((rango) => {
      const e = elementos.find(
        (x) =>
          x.tipo === "enfasis" && x.clase === clase && x.desde <= rango.from && rango.to <= x.hasta,
      );
      if (e) {
        const cambios = state.changes(e.ocultos.map((o) => ({ from: o.desde, to: o.hasta })));
        return {
          changes: cambios,
          range: EditorSelection.range(cambios.mapPos(rango.anchor), cambios.mapPos(rango.head)),
        };
      }
      if (rango.empty) {
        return {
          changes: { from: rango.from, insert: marca + marca },
          range: EditorSelection.cursor(rango.from + marca.length),
        };
      }
      const texto = state.sliceDoc(rango.from, rango.to);
      if (texto.includes("\n")) return { range: rango };
      const desde = rango.from + (texto.length - texto.trimStart().length);
      const hasta = rango.to - (texto.length - texto.trimEnd().length);
      if (desde >= hasta) return { range: rango };
      return {
        changes: [
          { from: desde, insert: marca },
          { from: hasta, insert: marca },
        ],
        range: EditorSelection.range(desde + marca.length, hasta + marca.length),
      };
    });
    dispatch(state.update(tr, { scrollIntoView: true, userEvent: "input.formato" }));
    return true;
  };
}

/** Cuántas estrellas abren un encabezado en esta línea (0 si no lo es): en la columna 0, y luego un
 * espacio (ni un tabulador ni el final de la línea: mae-org no lo toma por encabezado). */
export function estrellas(linea: string): number {
  let n = 0;
  while (linea[n] === "*") n++;
  if (n === 0) return 0;
  const sigue = linea[n];
  return sigue === " " ? n : 0;
}

/** La viñeta de un elemento de lista: su sangría, cuánto ocupa (sin el separador) y si va con
 * número. */
export interface Vineta {
  sangria: number;
  largo: number;
  ordenada: boolean;
  /** Si le sigue un espacio o un tabulador (si no, la línea acaba en la viñeta). */
  separador: boolean;
}

/** La viñeta de una línea (=-=, =+=, =*= con sangría, o un número con =.= o =)=), o null. */
export function vineta(linea: string): Vineta | null {
  let s = 0;
  while (linea[s] === " " || linea[s] === "\t") s++;
  const v = linea[s] ?? "";
  let d = s;
  while ((linea[d] ?? "") >= "0" && (linea[d] ?? "") <= "9" && d < linea.length) d++;
  const ordenada = d > s;
  if (
    ordenada
      ? linea[d] !== "." && linea[d] !== ")"
      : v !== "-" && v !== "+" && !(v === "*" && s > 0)
  )
    return null;
  const largo = ordenada ? d + 1 - s : 1;
  const sigue = linea[s + largo];
  if (sigue !== undefined && sigue !== " " && sigue !== "\t") return null;
  return { sangria: s, largo, ordenada, separador: sigue !== undefined };
}

/** Lo que ocupa el prefijo de lista: la sangría, la viñeta y su separador. */
const finDeVineta = (v: Vineta) => v.sangria + v.largo + (v.separador ? 1 : 0);

/** Las líneas que toca la selección, una vez cada una, en orden. */
function lineas(state: EditorState): number[] {
  const vistas = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) vistas.add(n);
  }
  return [...vistas].sort((x, y) => x - y);
}

function porLinea(
  cambio: (doc: Text, desde: number, texto: string) => ChangeSpec | null,
): StateCommand {
  return ({ state, dispatch }) => {
    if (!puede(state)) return false;
    const cambios: ChangeSpec[] = [];
    for (const n of lineas(state)) {
      const l = state.doc.line(n);
      const c = cambio(state.doc, l.from, l.text);
      if (c) cambios.push(c);
    }
    if (cambios.length > 0) {
      dispatch(
        state.update({ changes: cambios, scrollIntoView: true, userEvent: "input.formato" }),
      );
    }
    return true;
  };
}

/** El nivel de encabezado de cada línea de la selección: 0 la deja en párrafo. */
export function ponerNivel(nivel: number): StateCommand {
  return porLinea((_doc, desde, texto) => {
    const n = estrellas(texto);
    // Las estrellas con su separador (si lo hay), o la viñeta de una lista, se cambian por el prefijo.
    const v = n === 0 ? vineta(texto) : null;
    const largo = n > 0 ? Math.min(n + 1, texto.length) : v ? finDeVineta(v) : 0;
    const prefijo = nivel > 0 ? `${"*".repeat(nivel)} ` : "";
    if (texto.slice(0, largo) === prefijo) return null;
    return { from: desde, to: desde + largo, insert: prefijo };
  });
}

/**
 * Pone o quita la viñeta («- ») de cada línea de la selección. Una viñeta con número pasa a «-»; a un
 * encabezado se le quitan las estrellas.
 */
export const alternarLista: StateCommand = porLinea((_doc, desde, texto) => {
  const v = vineta(texto);
  if (v?.ordenada) return { from: desde + v.sangria, to: desde + v.sangria + v.largo, insert: "-" };
  if (v) return { from: desde + v.sangria, to: desde + finDeVineta(v), insert: "" };
  const n = estrellas(texto);
  const largo = n > 0 ? Math.min(n + 1, texto.length) : 0;
  return { from: desde, to: desde + largo, insert: "- " };
});

/**
 * La casilla de cada línea de la selección: si la tiene, se marca o desmarca; si es un elemento de
 * lista, se le pone «[ ] »; si no, pasa a «- [ ] ».
 */
export const alternarCasilla: StateCommand = porLinea((doc, desde, texto) => {
  const v = vineta(texto);
  if (v) {
    const tras = desde + finDeVineta(v);
    if (!v.separador) return { from: tras, insert: " [ ]" };
    return cambioCasilla(doc, tras) ?? { from: tras, insert: "[ ] " };
  }
  const n = estrellas(texto);
  const largo = n > 0 ? Math.min(n + 1, texto.length) : 0;
  return { from: desde, to: desde + largo, insert: "- [ ] " };
});

/**
 * Una línea de una tabla de org: empieza, tras la sangría, por «|». Es la definición de org, de una
 * línea, como el prefijo de un encabezado; las pruebas la comparan con las filas de mae-org.
 */
export function esLineaDeTabla(linea: string): boolean {
  return /^[ \t]*\|/.test(linea);
}

/** Una regla (=|---+---|=): tras la sangría, «|-». */
export function esRegla(linea: string): boolean {
  return /^[ \t]*\|-/.test(linea);
}

/** Las celdas de una fila, sin las barras de los bordes y recortadas (en org, una celda no lleva «|»). */
export function celdas(linea: string): string[] {
  let interior = linea.trim().slice(1);
  // «|» sola es una fila sin celdas.
  if (interior === "") return [];
  if (interior.endsWith("|")) interior = interior.slice(0, -1);
  return interior.split("|").map((c) => c.trim());
}

/** El ancho de un texto en una monoespaciada: sus grafemas («ñ» compuesta, o con su tilde aparte, es uno). */
const grafemas = new Intl.Segmenter("es", { granularity: "grapheme" });
const largo = (s: string) => Array.from(grafemas.segment(s)).length;

/**
 * Las líneas de una tabla, alineadas como las alinea org: todas las filas con el mismo número de
 * celdas, cada columna tan ancha como su celda más larga (en grafemas; los de ancho doble del CJK
 * cuentan uno), y las reglas a la medida. La sangría, la de la primera línea.
 */
export function alinearTabla(lineas: readonly string[]): string[] {
  const sangria = /^[ \t]*/.exec(lineas[0] ?? "")?.[0] ?? "";
  const filas = lineas.map((l) => (esRegla(l) ? null : celdas(l)));
  const n = Math.max(1, ...filas.map((f) => f?.length ?? 0));
  const anchos = Array.from({ length: n }, (_, c) =>
    Math.max(1, ...filas.map((f) => (f ? largo(f[c] ?? "") : 0))),
  );
  return filas.map(
    (f) =>
      sangria +
      (f === null
        ? `|${anchos.map((w) => "-".repeat(w + 2)).join("+")}|`
        : `| ${anchos.map((w, c) => (f[c] ?? "") + " ".repeat(w - largo(f[c] ?? ""))).join(" | ")} |`),
  );
}

/** Dónde empieza el texto de la celda `c` de una fila alineada (tras «| »), en unidades UTF-16. */
function inicioDeCelda(fila: string, c: number): number {
  let barras = -1;
  for (let i = 0; i < fila.length; i++) {
    if (fila[i] === "|" && ++barras === c) return i + 2;
  }
  return fila.length;
}

/**
 * Tab (sentido 1) y Mayús+Tab (-1) en una tabla: la alinea y lleva el cursor a la celda siguiente o
 * a la anterior. Desde la última celda, Tab añade una fila. Fuera de una tabla, false: la tecla sigue
 * a CodeMirror.
 */
export function celdaSiguiente(sentido: 1 | -1): StateCommand {
  return ({ state, dispatch }) => {
    if (!puede(state)) return false;
    const doc = state.doc;
    const cursor = state.selection.main.head;
    const actual = doc.lineAt(cursor);
    if (!esLineaDeTabla(actual.text)) return false;
    let primera = actual.number;
    let ultima = actual.number;
    while (primera > 1 && esLineaDeTabla(doc.line(primera - 1).text)) primera--;
    while (ultima < doc.lines && esLineaDeTabla(doc.line(ultima + 1).text)) ultima++;
    const lineas: string[] = [];
    for (let n = primera; n <= ultima; n++) lineas.push(doc.line(n).text);
    // La celda del cursor: cuántas barras hay antes de él en su línea.
    const fila0 = actual.number - primera;
    const antes = actual.text.slice(0, cursor - actual.from);
    const celda0 = Math.max(0, antes.split("|").length - 2);
    // Las celdas en orden: (fila, celda) de las filas que no son regla.
    let alineadas = alinearTabla(lineas);
    const columnas = (alineadas.find((l) => !esRegla(l)) ?? "").split("|").length - 2;
    const datos = alineadas.flatMap((l, f) => (esRegla(l) ? [] : [f]));
    const orden: (readonly [number, number])[] = datos.flatMap((f) =>
      Array.from({ length: columnas }, (_, c) => [f, c] as const),
    );
    // La posición del cursor en ese orden (en una regla, justo antes de la fila siguiente).
    let k = orden.findIndex(([f, c]) => f === fila0 && c === Math.min(celda0, columnas - 1));
    if (k < 0) {
      const siguiente = orden.findIndex(([f]) => f > fila0);
      k = (siguiente < 0 ? orden.length : siguiente) - (sentido === 1 ? 1 : 0);
    }
    let destino = k + sentido;
    if (destino >= orden.length) {
      alineadas = alinearTabla([...lineas, "|"]);
      destino = orden.length;
      orden.push([alineadas.length - 1, 0]);
    }
    destino = Math.max(0, destino);
    const [f, c] = orden[destino] ?? [0, 0];
    const desdeTabla = doc.line(primera).from;
    const inicioFila = alineadas.slice(0, f).reduce((s, l) => s + l.length + 1, 0);
    dispatch(
      state.update({
        changes: { from: desdeTabla, to: doc.line(ultima).to, insert: alineadas.join("\n") },
        selection: { anchor: desdeTabla + inicioFila + inicioDeCelda(alineadas[f] ?? "", c) },
        scrollIntoView: true,
        userEvent: "input.formato",
      }),
    );
    return true;
  };
}

/** Una tabla de partida (dos columnas, cabecera y una fila), con el cursor en su primera celda. */
export const insertarTabla: StateCommand = ({ state, dispatch }) => {
  if (!puede(state)) return false;
  const linea = state.doc.lineAt(state.selection.main.head);
  const tabla = alinearTabla(["| Columna 1 | Columna 2 |", "|-", "| |"]);
  const vacia = linea.text.trim() === "";
  const desde = vacia ? linea.from : linea.to;
  const insertar = (vacia ? "" : "\n") + tabla.join("\n");
  const inicioCuerpo = (vacia ? 0 : 1) + (tabla[0]?.length ?? 0) + 1 + (tabla[1]?.length ?? 0) + 1;
  dispatch(
    state.update({
      changes: { from: desde, to: vacia ? linea.to : desde, insert: insertar },
      selection: { anchor: desde + inicioCuerpo + 2 },
      scrollIntoView: true,
      userEvent: "input.formato",
    }),
  );
  return true;
};

/**
 * Las órdenes y sus atajos, los de un editor de documentos.
 * `atajo` es para CodeMirror; `rotulo`, para enseñarlo (la barra lo pone de título).
 */
export const ORDENES = [
  {
    id: "negrita",
    texto: "Negrita",
    atajo: "Mod-b",
    rotulo: "Ctrl+B",
    orden: alternarEnfasis("negrita"),
  },
  {
    id: "cursiva",
    texto: "Cursiva",
    atajo: "Mod-i",
    rotulo: "Ctrl+I",
    orden: alternarEnfasis("cursiva"),
  },
  {
    id: "parrafo",
    texto: "Párrafo",
    atajo: "Mod-Alt-0",
    rotulo: "Ctrl+Alt+0",
    orden: ponerNivel(0),
  },
  {
    id: "titulo-1",
    texto: "Título 1",
    atajo: "Mod-Alt-1",
    rotulo: "Ctrl+Alt+1",
    orden: ponerNivel(1),
  },
  {
    id: "titulo-2",
    texto: "Título 2",
    atajo: "Mod-Alt-2",
    rotulo: "Ctrl+Alt+2",
    orden: ponerNivel(2),
  },
  {
    id: "titulo-3",
    texto: "Título 3",
    atajo: "Mod-Alt-3",
    rotulo: "Ctrl+Alt+3",
    orden: ponerNivel(3),
  },
  {
    id: "lista",
    texto: "Lista",
    atajo: "Mod-Shift-8",
    rotulo: "Ctrl+Mayús+8",
    orden: alternarLista,
  },
  {
    id: "casilla",
    texto: "Casilla",
    atajo: "Mod-Shift-9",
    rotulo: "Ctrl+Mayús+9",
    orden: alternarCasilla,
  },
  { id: "tabla", texto: "Tabla", atajo: "Mod-Alt-t", rotulo: "Ctrl+Alt+T", orden: insertarTabla },
] as const;

/**
 * Los atajos, por delante del mapa de siempre: allí Mod-i es «seleccionar el nodo padre», que hoy no
 * hace nada (el editor no usa un lenguaje de CodeMirror; resalta mae-org) pero lo haría con uno. Con
 * el modo quitado, las órdenes devuelven false y la tecla sigue a CodeMirror.
 */
export const atajosFormato: Extension = Prec.high(
  keymap.of([
    ...ORDENES.map((o) => ({ key: o.atajo, run: o.orden })),
    // En una tabla, Tab y Mayús+Tab van de celda en celda (y la alinean); fuera, siguen a CodeMirror.
    { key: "Tab", run: celdaSiguiente(1) },
    { key: "Shift-Tab", run: celdaSiguiente(-1) },
  ]),
);

/** Un nodo al que se puede enlazar: su ID y su título (los del índice de la KB). */
export interface NodoEnlazable {
  id: string;
  titulo: string;
}

/**
 * La descripción de un enlace: sin corchetes, que la cerrarían o abrirían otro enlace
 * («]]» acaba la descripción en org), y en una línea.
 */
export function descripcionDeEnlace(texto: string): string {
  return texto
    .replaceAll("[", "(")
    .replaceAll("]", ")")
    .replace(/\s*\n\s*/g, " ");
}

/**
 * Enlaza a `nodo`: con una selección de una línea, la selección pasa a ser la
 * descripción (=[[id:X][lo seleccionado]]=); sin ella, o si ocupa varias líneas, se
 * escribe el enlace con el título del nodo en el cursor, sin tocar el texto.
 */
export function insertarEnlace(nodo: NodoEnlazable): StateCommand {
  return ({ state, dispatch }) => {
    if (!puede(state)) return false;
    const r = state.selection.main;
    const seleccion = state.sliceDoc(r.from, r.to);
    const envolver = !r.empty && !seleccion.includes("\n");
    const descripcion = descripcionDeEnlace(envolver ? seleccion : nodo.titulo) || nodo.id;
    const enlace = `[[id:${nodo.id}][${descripcion}]]`;
    const desde = envolver ? r.from : r.head;
    const hasta = envolver ? r.to : r.head;
    dispatch(
      state.update({
        changes: { from: desde, to: hasta, insert: enlace },
        selection: { anchor: desde + enlace.length },
        scrollIntoView: true,
        userEvent: "input.formato",
      }),
    );
    return true;
  };
}

/** Guarda (o, con null, olvida) la selección de cuando se abrió el buscador. */
const guardarSeleccion = StateEffect.define<EditorSelection | null>();

/**
 * La selección de cuando se abrió el buscador, movida con lo que se escriba mientras está abierto
 * (en la coedición, los demás siguen escribiendo); null con el buscador cerrado. Es la que cuenta
 * al cerrarlo, no la del editor en ese momento: al volver el foco al editor, Firefox pone la
 * selección del DOM al principio del texto, y CodeMirror solo lo deshace si lee ese cambio en los
 * 200 ms siguientes al foco. Con la máquina cargada llega más tarde, CodeMirror lo toma por una
 * selección de verdad, y el enlace iba al principio del documento en vez de envolver lo seleccionado.
 */
const seleccionAlAbrir = StateField.define<EditorSelection | null>({
  create: () => null,
  update(valor, tr) {
    for (const e of tr.effects) if (e.is(guardarSeleccion)) return e.value;
    return valor && tr.docChanged ? valor.map(tr.changes) : valor;
  },
});

/**
 * Ctrl+K: elige un nodo con `elegir` (el buscador) y enlaza a él. Con el modo quitado o
 * en solo lectura, false: la tecla sigue a CodeMirror. Lo elegido se aplica al texto de
 * ese momento (lo escrito mientras el buscador estaba abierto cuenta), sobre la selección de
 * cuando se abrió. Lleva lo que necesita abrirEnlace (también para el botón de la barra).
 */
export function atajoEnlace(elegir: () => Promise<NodoEnlazable | null>): Extension {
  return [
    seleccionAlAbrir,
    Prec.high(keymap.of([{ key: "Mod-k", run: (vista) => abrirEnlace(vista, elegir) }])),
  ];
}

/**
 * Abre el buscador y enlaza a lo elegido (la barra y Ctrl+K). Al cerrarse, elija o no, el editor
 * vuelve a la selección de cuando se abrió (movida con lo escrito mientras), y el enlace va ahí.
 * Esa selección la guarda el campo que pone atajoEnlace.
 */
export function abrirEnlace(
  vista: EditorView,
  elegir: () => Promise<NodoEnlazable | null>,
): boolean {
  if (!puede(vista.state)) return false;
  vista.dispatch({ effects: guardarSeleccion.of(vista.state.selection) });
  void elegir().then((nodo) => {
    // Sin ella (el estado se cambió entero mientras, al recargar el nodo), la de ahora.
    const seleccion = vista.state.field(seleccionAlAbrir, false) ?? vista.state.selection;
    vista.dispatch({ selection: seleccion, effects: guardarSeleccion.of(null) });
    if (nodo) insertarEnlace(nodo)(vista);
    vista.focus();
  });
  return true;
}
