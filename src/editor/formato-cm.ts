// SPDX-License-Identifier: GPL-3.0-or-later
// La edición con el formato a la vista en CodeMirror (ADR-0014), pasos 1 y 2. Con el modo puesto,
// un énfasis se ve con su formato y sin sus marcadores; un encabezado, con su tamaño y sin sus
// estrellas; un enlace, como enlace, con su descripción (o su destino, si no la tiene) y el destino al
// pasar por encima; una viñeta, como «•», y una casilla, como una casilla que se marca con un clic
// (escribe la «X» en el texto, como si se tecleara). El marcado se ve solo en el elemento donde está
// el cursor o un extremo de la selección (ese énfasis o enlace; la línea de ese encabezado o elemento
// de lista). Con el modo quitado, nada: el editor es el de siempre.
//
// Todo son decoraciones: el texto no cambia, así que copiar, deshacer y la coedición son
// los de siempre. Lo oculto es atómico para el cursor (EditorView.atomicRanges): las flechas no se
// paran en lo que no se ve. Las posiciones salen de mae-org (formato.ts, en su Worker); ninguna
// expresión regular propia (ADR-0003).
//
// La lógica está en funciones sin DOM (las prueban las pruebas de Node); el ViewPlugin solo pide el
// análisis cuando el modo está puesto.
import {
  type ChangeDesc,
  type EditorSelection,
  EditorState,
  type Extension,
  type RangeSet,
  type TransactionSpec,
  Transaction,
  Facet,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { ElementoFormato, Tramo } from "../mae-org/formato.ts";
import { ControlPeticiones } from "./resaltado-cm.ts";

/** Lo que el modo necesita: una función que dé los elementos de un texto (el Worker de mae-org). */
export type Formateador = (texto: string) => Promise<ElementoFormato[]>;

export interface OpcionesFormato {
  formatear: Formateador;
  /** Si el modo empieza puesto (se lee cada vez que se crea un estado: al abrir y al recargar). */
  inicial: () => boolean;
}

/** Pone (true) o quita (false) el formato a la vista. */
export const cambiarModo = StateEffect.define<boolean>();
/** Los elementos de un análisis (el plugin, al llegar; las pruebas, a mano). */
export const ponerElementos = StateEffect.define<readonly ElementoFormato[]>();

const OCULTAR = Decoration.replace({});

/** Las casillas que se dibujan: lo que hay entre los corchetes, y cómo se ve. */
const CASILLAS = new Map([
  ["[ ]", "sin marcar"],
  ["[X]", "marcada"],
  ["[-]", "a medias"],
] as const);

/**
 * El cambio que marca o desmarca la casilla que empieza en `pos`: una «X» por el espacio o por el
 * guion, y un espacio por la «X». null si ahí no hay una casilla.
 */
export function cambioCasilla(
  doc: Text,
  pos: number,
): { from: number; to: number; insert: string } | null {
  if (pos < 0 || pos + 3 > doc.length) return null;
  const casilla = doc.sliceString(pos, pos + 3);
  if (!CASILLAS.has(casilla as "[ ]")) return null;
  return { from: pos + 1, to: pos + 2, insert: casilla === "[X]" ? " " : "X" };
}

class Vineta extends WidgetType {
  override eq(otra: WidgetType): boolean {
    return otra instanceof Vineta;
  }
  toDOM(): HTMLElement {
    const s = document.createElement("span");
    s.className = "cm-fmt-vineta";
    s.textContent = "•";
    return s;
  }
}
const VINETA = Decoration.replace({ widget: new Vineta() });

class Casilla extends WidgetType {
  readonly casilla: string;
  readonly soloLectura: boolean;
  constructor(casilla: string, soloLectura: boolean) {
    super();
    this.casilla = casilla;
    this.soloLectura = soloLectura;
  }
  override eq(otra: WidgetType): boolean {
    return (
      otra instanceof Casilla &&
      otra.casilla === this.casilla &&
      otra.soloLectura === this.soloLectura
    );
  }
  toDOM(vista: EditorView): HTMLElement {
    const c = document.createElement("input");
    c.type = "checkbox";
    c.className = "cm-fmt-casilla";
    c.checked = this.casilla === "[X]";
    c.indeterminate = this.casilla === "[-]";
    c.disabled = this.soloLectura;
    // Sin quitar el foco al editor ni mover el cursor; el clic cambia el texto, y el texto, la casilla.
    c.addEventListener("mousedown", (e) => {
      e.preventDefault();
    });
    c.addEventListener("click", (e) => {
      e.preventDefault();
      // En solo lectura la casilla está desactivada (disabled): el navegador no da el clic.
      const cambio = cambioCasilla(vista.state.doc, vista.posAtDOM(c));
      if (cambio) vista.dispatch({ changes: cambio, userEvent: "input.casilla" });
    });
    return c;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Los elementos movidos con unos cambios. Lo escrito en un borde queda fuera del elemento (no crece
 * por los lados). Un elemento al que se le borró algo de lo que se oculta se quita hasta el próximo
 * análisis: ya no se sabe qué es.
 */
export function moverElementos(
  elementos: readonly ElementoFormato[],
  cambios: ChangeDesc,
): ElementoFormato[] {
  const mover = (t: Tramo): Tramo => ({
    desde: cambios.mapPos(t.desde, 1),
    hasta: cambios.mapPos(t.hasta, -1),
  });
  const fuera: ElementoFormato[] = [];
  for (const e of elementos) {
    const ocultos = e.ocultos.map(mover);
    const movido: ElementoFormato =
      e.tipo === "enlace"
        ? { ...e, ...mover(e), ocultos, destino: e.destino && mover(e.destino) }
        : { ...e, ...mover(e), ocultos };
    // Un cambio dentro de un marcador oculto (borrarlo, o cambiarlo por otro del mismo largo,
    // como «*» por «/») quita el elemento hasta el próximo análisis: si no, quedaría oculto algo
    // que ya no es su marcador. Lo escrito justo en un borde no lo toca. Una casilla es la
    // excepción: lo de dentro de sus corchetes se cambia al marcarla, y lo que se dibuja se lee del
    // texto (decorar), así que no se quita y no parpadea.
    const tocado = e.ocultos.some((o) => {
      let toca = false;
      cambios.iterChangedRanges((desdeA, hastaA) => {
        if (e.tipo === "casilla" && desdeA > o.desde && hastaA < o.hasta) return;
        if (
          desdeA === hastaA
            ? desdeA > o.desde && desdeA < o.hasta
            : desdeA < o.hasta && hastaA > o.desde
        )
          toca = true;
      });
      return toca;
    });
    // Uno que el cambio deja vacío (se reescribió todo lo que cubría, como al alinear una tabla) se
    // quita también: una marca vacía no se puede pintar, y el próximo análisis lo devuelve.
    if (!tocado && movido.desde < movido.hasta) fuera.push(movido);
  }
  return fuera;
}

/** Si un extremo de la selección (el ancla o el cursor de algún rango) cae en [desde, hasta]. */
export function tocaLaSeleccion(seleccion: EditorSelection, desde: number, hasta: number): boolean {
  const dentro = (p: number) => p >= desde && p <= hasta;
  return seleccion.ranges.some((r) => dentro(r.anchor) || dentro(r.head));
}

/** Si un extremo de la selección está dentro de [desde, hasta], sin contar los bordes. */
export function dentroDeLaSeleccion(
  seleccion: EditorSelection,
  desde: number,
  hasta: number,
): boolean {
  const dentro = (p: number) => p > desde && p < hasta;
  return seleccion.ranges.some((r) => dentro(r.anchor) || dentro(r.head));
}

export interface Decorado {
  /** Lo que se pinta: el formato de cada elemento y lo que se oculta. */
  decoraciones: DecorationSet;
  /** Solo lo que se oculta (atómico para el cursor). */
  ocultos: DecorationSet;
}

/**
 * Las decoraciones de unos elementos con una selección: cada énfasis con su clase y cada
 * encabezado con la suya en su línea (y su papel de encabezado, para la accesibilidad); el marcado
 * se oculta salvo en lo que toca un extremo de la selección: el propio énfasis, o la línea del
 * encabezado.
 */
export function decorar(
  elementos: readonly ElementoFormato[],
  seleccion: EditorSelection,
  doc: Text,
  soloLectura = false,
): Decorado {
  const formato = [];
  const ocultos = [];
  const enSuLinea = (e: Tramo) => {
    const linea = doc.lineAt(e.desde);
    return tocaLaSeleccion(seleccion, linea.from, linea.to);
  };
  for (const e of elementos) {
    let revelado: boolean;
    if (e.tipo === "enfasis") {
      formato.push(Decoration.mark({ class: `cm-fmt-${e.clase}` }).range(e.desde, e.hasta));
      revelado = tocaLaSeleccion(seleccion, e.desde, e.hasta);
    } else if (e.tipo === "enlace") {
      const destino = e.destino ? doc.sliceString(e.destino.desde, e.destino.hasta) : "";
      formato.push(
        Decoration.mark({
          class: "cm-fmt-enlace",
          attributes: destino ? { title: destino } : {},
        }).range(e.desde, e.hasta),
      );
      revelado = tocaLaSeleccion(seleccion, e.desde, e.hasta);
    } else if (e.tipo === "barra") {
      formato.push(Decoration.mark({ class: "cm-fmt-barra" }).range(e.desde, e.hasta));
      continue;
    } else if (e.tipo === "fila") {
      // La fila, en su línea; la de cabecera, en negrita; la regla, dibujada como una raya salvo en
      // la línea del cursor (allí, el texto tal cual).
      const clase = e.regla
        ? "cm-fmt-tabla"
        : e.cabecera
          ? "cm-fmt-tabla cm-fmt-tabla-cabecera"
          : "cm-fmt-tabla";
      formato.push(Decoration.line({ class: clase }).range(doc.lineAt(e.desde).from));
      if (e.regla && e.hasta > e.desde && !enSuLinea(e))
        formato.push(Decoration.mark({ class: "cm-fmt-tabla-regla" }).range(e.desde, e.hasta));
      continue;
    } else if (e.tipo === "termino") {
      formato.push(Decoration.mark({ class: "cm-fmt-termino" }).range(e.desde, e.hasta));
      continue;
    } else if (e.tipo === "metadatos") {
      // Entero, salvo con un extremo de la selección DENTRO (no en sus bordes): el principio del cuerpo
      // tras un cajón (su borde final) no lo revela.
      revelado = dentroDeLaSeleccion(seleccion, e.desde, e.hasta);
    } else if (e.tipo === "vineta") {
      if (!enSuLinea(e)) ocultos.push(VINETA.range(e.desde, e.hasta));
      continue;
    } else if (e.tipo === "casilla") {
      // Lo que se dibuja se lee del texto: tras marcarla, antes del próximo análisis, ya es la nueva.
      const casilla = doc.sliceString(e.desde, e.hasta);
      if (CASILLAS.has(casilla as "[ ]") && !enSuLinea(e)) {
        ocultos.push(
          Decoration.replace({ widget: new Casilla(casilla, soloLectura) }).range(e.desde, e.hasta),
        );
      }
      continue;
    } else {
      const linea = doc.lineAt(e.desde);
      formato.push(
        Decoration.line({
          class: `cm-fmt-titulo cm-fmt-titulo-${String(Math.min(e.nivel, 6))}`,
          attributes: { role: "heading", "aria-level": String(e.nivel) },
        }).range(linea.from),
      );
      revelado = enSuLinea(e);
    }
    if (revelado) continue;
    for (const o of e.ocultos) ocultos.push(OCULTAR.range(o.desde, o.hasta));
  }
  return {
    decoraciones: Decoration.set([...formato, ...ocultos], true),
    ocultos: Decoration.set(ocultos, true),
  };
}

interface EstadoFormato extends Decorado {
  activo: boolean;
  elementos: readonly ElementoFormato[];
}

const APAGADO = { decoraciones: Decoration.none, ocultos: Decoration.none };

/**
 * Un borrado (por ejemplo Ctrl+Retroceso, que borra un grupo de caracteres) que se llevaría parte
 * de un marcador oculto se recorta en su borde: sólo se borra lo que se ve, desde el cursor hasta el
 * marcador. Con un solo cambio de borrado; lo demás, tal cual. Devuelve el tramo a borrar, o null si
 * no hay que tocarlo.
 */
export function recortarBorrado(
  desde: number,
  hasta: number,
  cursor: number,
  ocultos: RangeSet<Decoration>,
): { desde: number; hasta: number } | null {
  const atras = cursor === hasta;
  // En un objeto: lo cambia la función de abajo.
  const visto = { recortado: false };
  ocultos.between(desde, hasta, (f, t) => {
    if (t <= desde || f >= hasta) return;
    visto.recortado = true;
    if (atras) desde = Math.max(desde, t);
    else hasta = Math.min(hasta, f);
  });
  return visto.recortado ? { desde, hasta } : null;
}

const recorteDeBorrados = (c: StateField<EstadoFormato>) =>
  EditorState.transactionFilter.of((tr): Transaction | TransactionSpec => {
    if (!tr.docChanged || !tr.isUserEvent("delete")) return tr;
    const estado = tr.startState.field(c, false);
    if (!estado?.activo) return tr;
    const cambios: [number, number, number][] = [];
    tr.changes.iterChanges((desdeA, hastaA, _desdeB, _hastaB, puesto) => {
      cambios.push([desdeA, hastaA, puesto.length]);
    });
    const [unico] = cambios;
    if (cambios.length !== 1 || !unico || unico[2] !== 0) return tr;
    const r = recortarBorrado(
      unico[0],
      unico[1],
      tr.startState.selection.main.head,
      estado.ocultos,
    );
    if (!r) return tr;
    if (r.desde >= r.hasta) return { selection: tr.startState.selection };
    return {
      changes: { from: r.desde, to: r.hasta },
      selection: { anchor: r.desde },
      userEvent: tr.annotation(Transaction.userEvent) ?? "delete",
      scrollIntoView: true,
    };
  });

/** Si el modo empieza puesto: se lee cada vez que se crea un estado (al abrir y al recargar). */
const modoInicial = Facet.define<() => boolean, () => boolean>({
  combine: (vs) => vs[0] ?? (() => false),
});

const campo = StateField.define<EstadoFormato>({
  create: (estado) => ({ activo: estado.facet(modoInicial)(), elementos: [], ...APAGADO }),
  update(valor, tr) {
    let { activo, elementos } = valor;
    // También si cambia el solo lectura: las casillas se dibujan sin poder marcarse.
    let cambio =
      tr.docChanged || tr.selection !== undefined || tr.startState.readOnly !== tr.state.readOnly;
    if (tr.docChanged) elementos = moverElementos(elementos, tr.changes);
    for (const e of tr.effects) {
      if (e.is(cambiarModo)) {
        cambio ||= e.value !== activo;
        activo = e.value;
      } else if (e.is(ponerElementos)) {
        elementos = e.value;
        cambio = true;
      }
    }
    // Lo que no toca ni el texto, ni la selección, ni el modo deja el mismo valor (las mismas
    // decoraciones: CodeMirror no vuelve a dibujar nada).
    if (!cambio) return valor;
    // Con el modo quitado no se guarda nada: al ponerlo, se pide otra vez.
    if (!activo) return { activo, elementos: [], ...APAGADO };
    return {
      activo,
      elementos,
      ...decorar(elementos, tr.newSelection, tr.newDoc, tr.state.readOnly),
    };
  },
  provide: (c) => [
    EditorView.decorations.from(c, (v) => v.decoraciones),
    EditorView.atomicRanges.of((vista) => vista.state.field(c).ocultos),
    recorteDeBorrados(c),
  ],
});

/** El estado del modo en un estado de CodeMirror (undefined si no lleva el modo). */
export function estadoFormato(estado: EditorState): Readonly<EstadoFormato> | undefined {
  return estado.field(campo, false);
}

/** Lo que escribe quien edita (y no un cambio de otro, que llega sin estos eventos). */
const DE_QUIEN_EDITA = ["input", "paste", "drop", "move"] as const;

/**
 * Con el formato a la vista, un cajón de propiedades oculto no es un sitio donde caiga nada: el
 * principio del cuerpo tras un encabezado está a la vista justo donde empieza el cajón, y lo que se
 * escribiera, pegara o soltara ahí quedaría entre el encabezado y su cajón (que dejaría de serlo). Un
 * solo cambio que inserta justo al principio de un cajón oculto va detrás de su =:END:=; un cursor que
 * se pone ahí, también. Lo demás, tal cual. Devuelve la transacción nueva, o null si no hay que tocarla.
 */
export function detrasDelCajon(tr: Transaction): TransactionSpec | null {
  const e = tr.startState.field(campo, false);
  if (!e?.activo) return null;
  const cajones = e.elementos.filter(
    (x): x is Extract<ElementoFormato, { tipo: "metadatos" }> =>
      x.tipo === "metadatos" &&
      x.cajon &&
      !dentroDeLaSeleccion(tr.startState.selection, x.desde, x.hasta),
  );
  if (cajones.length === 0) return null;
  const cajonEn = (p: number) => cajones.find((c) => c.desde === p);
  if (tr.docChanged) {
    if (!DE_QUIEN_EDITA.some((ev) => tr.isUserEvent(ev))) return null;
    const cambios: { desde: number; hasta: number; texto: string }[] = [];
    tr.changes.iterChanges((desde, hasta, _a, _b, texto) => {
      cambios.push({ desde, hasta, texto: texto.toString() });
    });
    const unico = cambios[0];
    if (cambios.length !== 1 || unico === undefined || unico.desde !== unico.hasta) return null;
    const c = cajonEn(unico.desde);
    if (!c) return null;
    const evento = DE_QUIEN_EDITA.find((ev) => tr.isUserEvent(ev)) ?? "input";
    return {
      changes: { from: c.hasta, insert: unico.texto },
      selection: { anchor: c.hasta + unico.texto.length },
      userEvent: evento,
      scrollIntoView: tr.scrollIntoView,
    };
  }
  if (tr.selection !== undefined) {
    const r = tr.selection.main;
    const c = r.empty ? cajonEn(r.head) : undefined;
    if (c && tr.selection.ranges.length === 1) return { selection: { anchor: c.hasta } };
  }
  return null;
}

/** El modo de formato a la vista: el campo con su estado y el plugin que pide los elementos. */
export function formatoALaVista(opciones: OpcionesFormato): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      private control: ControlPeticiones<ElementoFormato[]> | undefined;
      private readonly vista: EditorView;
      constructor(vista: EditorView) {
        this.vista = vista;
        this.seguirAlModo();
      }
      /** Con el modo puesto, se analiza (y se sigue lo escrito); con el modo quitado, nada. */
      private seguirAlModo(): void {
        const activo = this.vista.state.field(campo).activo;
        if (activo && !this.control) {
          const vista = this.vista;
          const control = new ControlPeticiones(
            opciones.formatear,
            () => ({ texto: vista.state.sliceDoc(), longitud: vista.state.doc.length }),
            (elementos, c) => {
              vista.dispatch({ effects: ponerElementos.of(moverElementos(elementos, c)) });
            },
          );
          this.control = control;
          control.iniciar();
        } else if (!activo && this.control) {
          this.control.destruir();
          this.control = undefined;
        }
      }
      update(u: ViewUpdate): void {
        this.control?.actualizar(u.docChanged, u.changes);
        this.seguirAlModo();
      }
      destroy(): void {
        this.control?.destruir();
      }
    },
  );
  return [
    modoInicial.of(opciones.inicial),
    campo,
    plugin,
    EditorState.transactionFilter.of((tr) => detrasDelCajon(tr) ?? tr),
  ];
}

/** Dónde se recuerda el modo, por navegador. */
export const CLAVE_MODO = "mae-web.modo-edicion";

type Almacen = Pick<Storage, "getItem" | "setItem">;

/**
 * El modo guardado. Por omisión, el formato a la vista;
 * el texto plano, solo si se eligió.
 */
export function leerModo(almacen: Almacen | undefined): boolean {
  try {
    return almacen?.getItem(CLAVE_MODO) !== "texto";
  } catch {
    // Un navegador que no deja usar localStorage: el modo por omisión.
    return true;
  }
}

/** localStorage, o undefined si leerlo falla (con los datos del sitio bloqueados, el propio acceso lanza). */
export function almacenLocal(
  g: { readonly localStorage?: Almacen } = globalThis,
): Almacen | undefined {
  try {
    return g.localStorage;
  } catch {
    return undefined;
  }
}

export function guardarModo(almacen: Almacen | undefined, activo: boolean): void {
  try {
    almacen?.setItem(CLAVE_MODO, activo ? "formato" : "texto");
  } catch {
    // Sin localStorage, el modo vale para esta página y no se recuerda.
  }
}
