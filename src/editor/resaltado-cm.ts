// SPDX-License-Identifier: GPL-3.0-or-later
// El resaltado en CodeMirror (ADR-0003): las decoraciones salen de mae-org (`syntax`, en el
// Worker de mae-org) y son solo de vista: nunca cambian el texto. Una petición a la vez: si se
// escribe mientras tanto, el resultado (que es del texto de entonces) se mueve con lo escrito al
// llegar, y se pide otra. El reanálisis por sección llegará después; por ahora se analiza el
// documento entero.
//
// La lógica está en ControlResaltado, sin DOM (la prueban las pruebas de Node); el ViewPlugin solo le
// pasa lo que ocurre en la vista.
import { ChangeSet, type Range, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import type { Tocado } from "../mae-org/protocolo.ts";
import type { Decoracion, Resaltado } from "../mae-org/resaltado.ts";

/**
 * Lo que el resaltado necesita: una función que resalte un documento (el cliente del Worker de
 * mae-org, resaltarDocumento), por sección cuando `tocado` lo permite, y otra que lo olvide.
 */
export interface Resaltador {
  resaltar: (texto: string, documento: string, tocado: Tocado | null) => Promise<Resaltado>;
  olvidar?: (documento: string) => void;
}

/** Un resaltado y lo escrito desde que se pidió (para moverlo al texto de ahora). */
const ponerResaltado = StateEffect.define<{ r: Resaltado; cambios: ChangeSet }>();

const decoraciones = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(valor, tr) {
    let v = valor.map(tr.changes);
    for (const e of tr.effects)
      if (e.is(ponerResaltado)) v = aplicarResaltado(v, e.value.r, e.value.cambios);
    return v;
  },
  provide: (campo) => EditorView.decorations.from(campo),
});

/**
 * Lo que tocan unos cambios, en posiciones del texto de antes (el tramo de su primer cambio al de
 * su último), con la longitud de ese texto: lo que ResaltadoPorSeccion necesita para saber qué
 * sección cambió. Null si no cambian nada.
 */
export function tocadoPor(
  cambios: ChangeSet,
): { desde: number; hasta: number; longitudAntes: number } | null {
  let desde = Infinity;
  let hasta = -Infinity;
  cambios.iterChangedRanges((de, a) => {
    desde = Math.min(desde, de);
    hasta = Math.max(hasta, a);
  });
  return desde <= hasta ? { desde, hasta, longitudAntes: cambios.length } : null;
}

/**
 * Un resaltado sobre las decoraciones que había (ya movidas al mismo texto): el entero las cambia
 * todas; el de una sección cambia las que caen enteras en su región [desde, hasta) por las suyas, y
 * deja las demás (las de fuera, y las que la abarcan, como el encabezado que la contiene).
 */
export function aplicarResaltado(
  previas: DecorationSet,
  r: Resaltado,
  cambios?: ChangeSet,
): DecorationSet {
  const nuevas = aDecoraciones(r.decoraciones);
  const movidas = cambios ? nuevas.map(cambios) : nuevas;
  if (r.completo) return movidas;
  // La región, movida con lo escrito desde la petición (lo escrito en sus bordes, dentro).
  const desde = cambios ? cambios.mapPos(r.desde, -1) : r.desde;
  const hasta = cambios ? cambios.mapPos(r.hasta, 1) : r.hasta;
  const add: Range<Decoration>[] = [];
  movidas.between(0, Number.MAX_SAFE_INTEGER, (de, a, valor) => {
    add.push(valor.range(de, a));
  });
  return previas.update({
    filterFrom: desde,
    filterTo: hasta,
    filter: (de, a) => !(de >= desde && a <= hasta),
    add,
    sort: true,
  });
}

/**
 * Una decoración de mae-org como marca. La de un encabezado (org-headline) cubre su subárbol y es la
 * única que cruza secciones: lo escrito justo al final de su última sección es suyo, así que crece
 * por el final (si no, un reanálisis de esa sección la dejaría corta). Las demás se rehacen con el
 * análisis de su sección.
 */
function marca(d: Decoracion) {
  return Decoration.mark({ class: d.clase, inclusiveEnd: d.clase === "org-headline" }).range(
    d.desde,
    d.hasta,
  );
}

/** Las decoraciones de mae-org (nunca vacías: resaltar() las quita) como marcas de CodeMirror. */
export function aDecoraciones(decos: readonly Decoracion[]): DecorationSet {
  return Decoration.set(decos.map(marca), true);
}

/**
 * Pide a mae-org el análisis de un texto, una petición a la vez, y pone el resultado movido con lo
 * escrito mientras tanto (`poner` recibe el resultado y esos cambios). Lo usan el resaltado y el
 * formato a la vista (formato-cm.ts).
 */
export class ControlPeticiones<T> {
  private readonly analizar: (texto: string, cambios: ChangeSet | null) => Promise<T>;
  private readonly leer: () => { texto: string; longitud: number };
  private readonly poner: (resultado: T, cambios: ChangeSet) => void;
  private pidiendo = false;
  private sucio = true;
  private vivo = true;
  /** Lo escrito desde la petición en curso (para mover su resultado). */
  private desdeLaPeticion: ChangeSet | undefined;
  /** Lo escrito desde que se mandó el último texto (null: aún no se mandó ninguno). */
  private desdeElEnvio: ChangeSet | null = null;

  constructor(
    analizar: (texto: string, cambios: ChangeSet | null) => Promise<T>,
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
    if (this.desdeElEnvio) this.desdeElEnvio = this.desdeElEnvio.compose(cambios);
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
    const cambios = this.desdeElEnvio;
    this.desdeElEnvio = ChangeSet.empty(longitud);
    this.analizar(texto, cambios)
      .then((resultado) => {
        const c = this.desdeLaPeticion;
        if (!this.vivo || !c) return;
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

let documentos = 0;

/**
 * El resaltado de un documento: por sección cuando lo escrito desde el último envío cae en una
 * sola (ResaltadoPorSeccion, en el Worker), entero si no; movido con lo escrito mientras se
 * analizaba. Cada uno es un documento aparte para el Worker.
 */
export class ControlResaltado extends ControlPeticiones<Resaltado> {
  readonly documento: string;

  constructor(
    resaltador: Resaltador,
    leer: () => { texto: string; longitud: number },
    poner: (r: Resaltado, cambios: ChangeSet) => void,
  ) {
    const documento = `doc-${String(++documentos)}`;
    super(
      (texto, cambios) => resaltador.resaltar(texto, documento, cambios && tocadoPor(cambios)),
      leer,
      poner,
    );
    this.documento = documento;
  }
}

/** El resaltado de mae-org en una vista: un campo de decoraciones y el plugin que las pide. */
export function resaltado(resaltador: Resaltador) {
  const plugin = ViewPlugin.fromClass(
    class {
      private readonly control: ControlResaltado;
      constructor(vista: EditorView) {
        this.control = new ControlResaltado(
          resaltador,
          () => ({ texto: vista.state.sliceDoc(), longitud: vista.state.doc.length }),
          (r, cambios) => {
            vista.dispatch({ effects: ponerResaltado.of({ r, cambios }) });
          },
        );
        this.control.iniciar();
      }
      update(u: ViewUpdate): void {
        this.control.actualizar(u.docChanged, u.changes);
      }
      destroy(): void {
        this.control.destruir();
        resaltador.olvidar?.(this.control.documento);
      }
    },
  );
  return [decoraciones, plugin];
}
