// SPDX-License-Identifier: GPL-3.0-or-later
// La autoridad central de las pestañas de un navegador. Vive en el SharedWorker, que es el único
// dueño del Y.Doc de cada nodo (ADR-0004): las pestañas no tienen Y.Doc, porque con el identificador de
// cliente fijo de MAE dos pestañas serían dos escritores con el mismo identificador. Cada pestaña
// edita con CodeMirror y @codemirror/collab: manda sus cambios a la autoridad con la versión sobre la
// que los hizo, y recibe en orden los cambios aceptados (los suyos, los de otras pestañas y los que
// llegan de MAE).
//
// Los textos se parten solo por "\n" (las pestañas usan lineSeparator "\n"): un "\r" es un carácter
// más y se guarda tal cual.
import { rebaseUpdates, type Update } from "@codemirror/collab";
import { ChangeSet, Text } from "@codemirror/state";

/** Un cambio aceptado: lo que la autoridad reparte, en orden, a todas las pestañas. */

/** Un empujón que dejaría el cuerpo por encima del tope (y más grande que antes): no se acepta. */
export class TopeDelNodo extends RangeError {
  override name = "TopeDelNodo";
  readonly bytes: number;
  readonly tope: number;
  constructor(bytes: number, tope: number) {
    super(
      `el nodo pasaría de ${String(tope)} bytes (quedaría en ${String(bytes)}): no se acepta lo que lo agranda`,
    );
    this.bytes = bytes;
    this.tope = tope;
  }
}

const codificador = new TextEncoder();

/** Los bytes de UTF-8 de un texto de CodeMirror (con "\n" entre líneas; un sustituto suelto, 3). */
export function bytesUtf8(texto: Text): number {
  let n = texto.lines - 1;
  for (const linea of texto.iterLines()) n += codificador.encode(linea).length;
  return n;
}
export interface CambioAceptado {
  changes: ChangeSet;
  /** La pestaña que lo hizo, o ID_EXTERNO si llegó de MAE. */
  clientID: string;
}

/** El clientID de los cambios que no vienen de una pestaña (los de otros editores, por MAE). */
export const ID_EXTERNO = "mae";

export function textoDe(cadena: string): Text {
  return Text.of(cadena.split("\n"));
}

const alto = (c: number) => c >= 0xd800 && c <= 0xdbff;
const bajo = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * Si un cambio parte un carácter de fuera del plano básico (un par sustituto) o inserta mitades
 * sueltas. Yjs cambiaría la mitad suelta por U+FFFD y CodeMirror no: el texto dejaría de ser el mismo
 * (y lo escrito no se guardaría tal cual). Los comandos de CodeMirror nunca lo hacen.
 */
export function parteUnCaracter(texto: Text, changes: ChangeSet): boolean {
  let malo = false;
  const corta = (pos: number) =>
    pos > 0 &&
    pos < texto.length &&
    alto(texto.sliceString(pos - 1, pos).charCodeAt(0)) &&
    bajo(texto.sliceString(pos, pos + 1).charCodeAt(0));
  changes.iterChanges((desde, hasta, _b, _c, insertado) => {
    if (corta(desde) || corta(hasta)) malo = true;
    if (!insertado.sliceString(0, insertado.length, "\n").isWellFormed()) malo = true;
  });
  return malo;
}

export class Autoridad {
  private readonly aceptados: CambioAceptado[] = [];
  /** La versión del primer cambio que queda en `aceptados` (los de antes se recortaron). */
  private base = 0;
  private actual: Text;

  constructor(texto: string) {
    this.actual = textoDe(texto);
  }

  /** La versión: cuántos cambios se han aceptado. */
  get version(): number {
    return this.base + this.aceptados.length;
  }

  /** La versión más vieja desde la que todavía se puede traer o empujar. */
  get versionMinima(): number {
    return this.base;
  }

  /**
   * Olvida los cambios anteriores a `version` (la más vieja que tiene alguna pestaña abierta). Una
   * pestaña más vieja ya no puede ponerse al día cambio a cambio: tiene que volver a cargar el texto.
   */
  recortar(version: number): void {
    if (!Number.isInteger(version) || version < this.base || version > this.version) {
      throw new RangeError(
        `versión ${String(version)} fuera de ${String(this.base)}..${String(this.version)}`,
      );
    }
    this.aceptados.splice(0, version - this.base);
    this.base = version;
  }

  get texto(): string {
    return this.actual.sliceString(0, this.actual.length, "\n");
  }

  /** La longitud del texto, en unidades UTF-16 (las de CodeMirror y las de Y.Text). */
  get longitud(): number {
    return this.actual.length;
  }

  /**
   * Los cambios de una pestaña, hechos sobre `version`. Si otros se aceptaron antes, se rebasan sobre
   * ellos (y los que ya estaban aceptados se descartan). Devuelve los que se aceptan ahora, ya sobre
   * el texto anterior a ellos, para que quien llama los lleve al Y.Doc.
   */
  // Un cambio para un texto de otra longitud lo rechaza el propio ChangeSet al aplicarse (RangeError),
  // antes de aceptar nada.
  /**
   * `topeBytes` (0, sin tope): el tope del cuerpo en bytes de UTF-8 (ADR-109 D6 de MAE). Un empujón
   * que lo dejaría por encima *y* más grande que antes se rechaza entero (TopeDelNodo); uno que lo
   * deja igual o lo achica, aunque ya pase del tope, se acepta.
   */
  empujar(version: number, cambios: readonly Update[], topeBytes = 0): CambioAceptado[] {
    if (!Number.isInteger(version) || version < this.base || version > this.version) {
      throw new RangeError(
        `versión ${String(version)} fuera de ${String(this.base)}..${String(this.version)}`,
      );
    }
    if (cambios.some((c) => c.clientID === ID_EXTERNO)) {
      throw new RangeError(
        `"${ID_EXTERNO}" es el identificador de los cambios de MAE, no de una pestaña`,
      );
    }
    const rebasados = rebaseUpdates(cambios, this.aceptados.slice(version - this.base));
    // Todo o nada: se comprueban todos antes de aceptar ninguno (si no, la autoridad y el Y.Doc, al
    // que quien llama lleva solo lo devuelto, dejarían de coincidir).
    let texto = this.actual;
    const nuevos: CambioAceptado[] = [];
    for (const c of rebasados) {
      if (parteUnCaracter(texto, c.changes)) {
        throw new RangeError("el cambio parte un carácter (un par sustituto)");
      }
      texto = c.changes.apply(texto);
      nuevos.push({ changes: c.changes, clientID: c.clientID });
    }
    // Una unidad UTF-16 son como mucho 3 bytes de UTF-8: por debajo de eso no hace falta contar.
    if (topeBytes > 0 && texto.length * 3 > topeBytes) {
      const despues = bytesUtf8(texto);
      if (despues > topeBytes && despues > bytesUtf8(this.actual)) {
        throw new TopeDelNodo(despues, topeBytes);
      }
    }
    this.actual = texto;
    this.aceptados.push(...nuevos);
    return nuevos;
  }

  /** Un cambio que llega de fuera (de MAE), sobre el texto actual. */
  externo(changes: ChangeSet): void {
    if (parteUnCaracter(this.actual, changes)) {
      throw new RangeError("el cambio externo parte un carácter (un par sustituto)");
    }
    this.actual = changes.apply(this.actual);
    this.aceptados.push({ changes, clientID: ID_EXTERNO });
  }

  /** Los cambios aceptados desde `version`, en orden. */
  desde(version: number): readonly CambioAceptado[] {
    if (!Number.isInteger(version) || version < this.base || version > this.version) {
      throw new RangeError(
        `versión ${String(version)} fuera de ${String(this.base)}..${String(this.version)}`,
      );
    }
    return this.aceptados.slice(version - this.base);
  }
}
