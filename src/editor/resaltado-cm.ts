// SPDX-License-Identifier: GPL-3.0-or-later
// El resaltado en CodeMirror (ADR-0003): las decoraciones salen de mae-org (`syntax`, en el
// Worker de mae-org) y son solo de vista: nunca cambian el texto. Una petición a la vez: si se
// escribe mientras tanto, el resultado (que es del texto de entonces) se mueve con lo escrito al
// llegar, y se pide otra. El reanálisis por sección llegará después; por ahora se analiza el
// documento entero.
//
// La lógica está en ControlResaltado, sin DOM (la prueban las pruebas de Node); el ViewPlugin solo le
// pasa lo que ocurre en la vista.
import { ChangeSet, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import type { Decoracion } from "../mae-org/resaltado.ts";

/** Lo que el resaltado necesita: una función que resalte un texto (el cliente del Worker de mae-org). */
export type Resaltador = (texto: string) => Promise<Decoracion[]>;

const ponerDecoraciones = StateEffect.define<DecorationSet>();

const decoraciones = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(valor, tr) {
    let v = valor.map(tr.changes);
    for (const e of tr.effects) if (e.is(ponerDecoraciones)) v = e.value;
    return v;
  },
  provide: (campo) => EditorView.decorations.from(campo),
});

/** Las decoraciones de mae-org (nunca vacías: resaltar() las quita) como marcas de CodeMirror. */
export function aDecoraciones(decos: readonly Decoracion[]): DecorationSet {
  return Decoration.set(
    decos.map((d) => Decoration.mark({ class: d.clase }).range(d.desde, d.hasta)),
    true,
  );
}

/**
 * Pide a mae-org el análisis de un texto, una petición a la vez, y pone el resultado movido con lo
 * escrito mientras tanto (`poner` recibe el resultado y esos cambios). Lo usan el resaltado y el
 * formato a la vista (formato-cm.ts).
 */
export class ControlPeticiones<T> {
  private readonly analizar: (texto: string) => Promise<T>;
  private readonly leer: () => { texto: string; longitud: number };
  private readonly poner: (resultado: T, cambios: ChangeSet) => void;
  private pidiendo = false;
  private sucio = true;
  private vivo = true;
  /** Lo escrito desde la petición en curso (para mover su resultado). */
  private desdeLaPeticion: ChangeSet | undefined;

  constructor(
    analizar: (texto: string) => Promise<T>,
    leer: () => { texto: string; longitud: number },
    poner: (resultado: T, cambios: ChangeSet) => void,
  ) {
    this.analizar = analizar;
    this.leer = leer;
    this.poner = poner;
  }

  iniciar(): void {
    this.pedir();
  }

  /** Lo que pasó en la vista: si cambió el texto, se acumula y se pide otra vez. */
  actualizar(cambioElTexto: boolean, cambios: ChangeSet): void {
    if (!cambioElTexto) return;
    this.sucio = true;
    if (this.desdeLaPeticion) this.desdeLaPeticion = this.desdeLaPeticion.compose(cambios);
    this.pedir();
  }

  destruir(): void {
    this.vivo = false;
  }

  private pedir(): void {
    if (this.pidiendo || !this.sucio || !this.vivo) return;
    this.pidiendo = true;
    this.sucio = false;
    const { texto, longitud } = this.leer();
    this.desdeLaPeticion = ChangeSet.empty(longitud);
    this.analizar(texto)
      .then((resultado) => {
        const c = this.desdeLaPeticion;
        if (!this.vivo || !c) return;
        // Lo escrito mientras mae-org analizaba: el resultado se mueve con ello.
        this.poner(resultado, c);
      })
      .catch((e: unknown) => {
        console.error("el análisis de mae-org falló:", e);
      })
      .finally(() => {
        this.pidiendo = false;
        this.desdeLaPeticion = undefined;
        if (this.sucio) this.pedir();
      });
  }
}

/** El resaltado: las decoraciones de mae-org, movidas con lo escrito mientras se analizaba. */
export class ControlResaltado extends ControlPeticiones<Decoracion[]> {
  constructor(
    resaltar: Resaltador,
    leer: () => { texto: string; longitud: number },
    poner: (d: DecorationSet) => void,
  ) {
    super(resaltar, leer, (decos, c) => {
      poner(aDecoraciones(decos).map(c));
    });
  }
}

export function resaltado(resaltar: Resaltador) {
  const plugin = ViewPlugin.fromClass(
    class {
      private readonly control: ControlResaltado;
      constructor(vista: EditorView) {
        this.control = new ControlResaltado(
          resaltar,
          () => ({ texto: vista.state.sliceDoc(), longitud: vista.state.doc.length }),
          (d) => {
            vista.dispatch({ effects: ponerDecoraciones.of(d) });
          },
        );
        this.control.iniciar();
      }
      update(u: ViewUpdate): void {
        this.control.actualizar(u.docChanged, u.changes);
      }
      destroy(): void {
        this.control.destruir();
      }
    },
  );
  return [decoraciones, plugin];
}
