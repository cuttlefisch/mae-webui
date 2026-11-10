// SPDX-License-Identifier: GPL-3.0-or-later
// La edición con el formato a la vista en CodeMirror (ADR-0014), primer paso: énfasis y
// encabezados. Con el modo puesto, un énfasis se ve con su formato y sin sus marcadores, y un
// encabezado, con su tamaño y sin sus estrellas; el marcado se ve solo en el elemento donde está el
// cursor o un extremo de la selección (ese énfasis, la línea de ese encabezado). Con el modo quitado,
// nada: el editor es el de siempre.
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
    const movido = { ...e, ...mover(e), ocultos };
    // Un cambio dentro de un marcador oculto (borrarlo, o cambiarlo por otro del mismo largo,
    // como «*» por «/») quita el elemento hasta el próximo análisis: si no, quedaría oculto algo
    // que ya no es su marcador. Lo escrito justo en un borde no lo toca.
    const tocado = e.ocultos.some((o) => {
      let toca = false;
      cambios.iterChangedRanges((desdeA, hastaA) => {
        if (
          desdeA === hastaA
            ? desdeA > o.desde && desdeA < o.hasta
            : desdeA < o.hasta && hastaA > o.desde
        )
          toca = true;
      });
      return toca;
    });
    if (!tocado) fuera.push(movido);
  }
  return fuera;
}

/** Si un extremo de la selección (el ancla o el cursor de algún rango) cae en [desde, hasta]. */
export function tocaLaSeleccion(seleccion: EditorSelection, desde: number, hasta: number): boolean {
  const dentro = (p: number) => p >= desde && p <= hasta;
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
): Decorado {
  const formato = [];
  const ocultos = [];
  for (const e of elementos) {
    let revelado: boolean;
    if (e.tipo === "enfasis") {
      formato.push(Decoration.mark({ class: `cm-fmt-${e.clase}` }).range(e.desde, e.hasta));
      revelado = tocaLaSeleccion(seleccion, e.desde, e.hasta);
    } else {
      const linea = doc.lineAt(e.desde);
      formato.push(
        Decoration.line({
          class: `cm-fmt-titulo cm-fmt-titulo-${String(Math.min(e.nivel, 6))}`,
          attributes: { role: "heading", "aria-level": String(e.nivel) },
        }).range(linea.from),
      );
      revelado = tocaLaSeleccion(seleccion, linea.from, linea.to);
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
    let cambio = tr.docChanged || tr.selection !== undefined;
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
    return { activo, elementos, ...decorar(elementos, tr.newSelection, tr.newDoc) };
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
  return [modoInicial.of(opciones.inicial), campo, plugin];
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
