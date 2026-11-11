// SPDX-License-Identifier: GPL-3.0-or-later
// Resaltado del documento entero con la operación `syntax` de mae-org (desde mae-org-v0.2.0): cada nodo
// y cada símbolo estructural del análisis, con su tipo, menos el texto llano, los espacios y los
// finales de línea. El tipo da la clase CSS; nada de expresiones regulares propias (ADR-0003).
//
// El reanálisis por sección (`syntaxSection`): `ResaltadoPorSeccion` guarda las
// secciones del último análisis entero y, si un cambio cae dentro del cuerpo de una sola, vuelve a
// analizar solo esa; si no, o si mae-org pide el análisis entero, el documento entero.
//
// Para el estilo: un tramo HEADLINE cubre el encabezado con todo su subárbol, y los de los objetos
// (BOLD, LINK…) incluyen el espacio que los sigue, como en org-element. El encabezado se pinta con
// org-stars, org-headline-title y compañía, no con org-headline.
import type { MaeOrg, SyntaxFile, SyntaxSectionInfo, SyntaxSpans } from "mae-org";
import { conversorUtf8aUtf16 } from "./posiciones";

export interface Decoracion {
  /** Inicio, en unidades UTF-16. */
  desde: number;
  /** Fin (excluido), en unidades UTF-16. */
  hasta: number;
  clase: string;
}

/** La clase CSS de un tipo de mae-org: "HEADLINE_TITLE" da "org-headline-title". */
export function claseDe(tipo: string): string {
  return `org-${tipo.toLowerCase().replaceAll("_", "-")}`;
}

export function resaltar(maeOrg: MaeOrg, texto: string): Decoracion[] {
  return decoracionesDe(maeOrg.syntax({ text: texto }), texto, 0, 0);
}

/**
 * Las decoraciones de unos tramos de `syntax` o `syntaxSection`. `texto` es el que se analizó (el
 * entero, o el de la sección), y sus tramos van desde el byte `baseBytes` del documento; las
 * decoraciones salen desde la unidad UTF-16 `baseUtf16` del documento.
 */
function decoracionesDe(
  { kinds, spans }: SyntaxSpans,
  texto: string,
  baseBytes: number,
  baseUtf16: number,
): Decoracion[] {
  if (spans.length % 3 !== 0) {
    throw new Error(`syntax devolvió ${String(spans.length)} números: no son tríos`);
  }
  const clases = kinds.map(claseDe);
  const conversor = conversorUtf8aUtf16(texto);
  const aUtf16 = (b: number) => baseUtf16 + conversor(b - baseBytes);
  const decoraciones: Decoracion[] = [];
  for (let i = 0; i < spans.length; i += 3) {
    const [tipo, inicio, fin] = [spans[i] ?? -1, spans[i + 1] ?? 0, spans[i + 2] ?? 0];
    const clase = clases[tipo];
    if (clase === undefined) {
      throw new Error(`syntax devolvió un tipo fuera de kinds: ${String(tipo)}`);
    }
    if (fin < inicio) {
      throw new Error(`syntax devolvió un tramo al revés: ${String(inicio)}-${String(fin)}`);
    }
    if (fin > inicio) decoraciones.push({ desde: aUtf16(inicio), hasta: aUtf16(fin), clase });
  }
  // mae-org da el orden del documento (por inicio; a igual inicio, el padre antes que sus hijos), y
  // MAE lo fija con una prueba (2026-11-08). Se comprueba en una pasada y solo si no se cumple se
  // ordena: por inicio y, a igual inicio, el más largo primero (sort es estable: a igual tramo queda
  // el orden de mae-org, que anida bien).
  if (!enOrden(decoraciones)) decoraciones.sort((a, b) => a.desde - b.desde || b.hasta - a.hasta);
  return decoraciones;
}

/** Si las decoraciones van por inicio y, a igual inicio, de la más larga a la más corta. */
export function enOrden(decoraciones: readonly Decoracion[]): boolean {
  for (let i = 1; i < decoraciones.length; i++) {
    const a = decoraciones[i - 1];
    const b = decoraciones[i];
    if (!a || !b) continue;
    if (b.desde < a.desde || (b.desde === a.desde && b.hasta > a.hasta)) return false;
  }
  return true;
}

/** Lo que da un resaltado: el documento entero, o solo la región [desde, hasta) del texto nuevo. */
export type Resaltado =
  | { completo: true; decoraciones: Decoracion[] }
  | { completo: false; desde: number; hasta: number; decoraciones: Decoracion[] };

/** Los bytes UTF-8 de texto[desde, hasta). */
function bytesUtf8(texto: string, desde: number, hasta: number): number {
  let n = 0;
  for (let i = desde; i < hasta; i++) {
    const c = texto.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < hasta) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** Si todos los finales de línea de `texto` son los del fichero. */
export function finalesDeLinea(texto: string, final: SyntaxFile["line_ending"]): boolean {
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (c !== "\r" && c !== "\n") continue;
    const crlf = c === "\r" && texto[i + 1] === "\n";
    if (final === "crlf" ? !crlf : final === "lf" ? c !== "\n" : c !== "\r") return false;
    if (crlf) i++;
  }
  return true;
}

/** Una sección del último análisis, con sus límites también en UTF-16. */
interface Seccion {
  info: SyntaxSectionInfo;
  inicio: number;
  fin: number;
}

/**
 * El resaltado de un documento que se edita: el primero, entero; los siguientes, si el cambio
 * respecto del texto anterior cae dentro del cuerpo de una sola sección, solo esa sección con
 * `syntaxSection`. Lo que cambia la línea de un encabezado, cruza secciones o lo que mae-org dice que
 * pide el análisis entero (`needs_full`), entero. Las pruebas comparan, edición a edición, el
 * resultado con el del análisis entero del texto nuevo.
 */
export class ResaltadoPorSeccion {
  private readonly maeOrg: MaeOrg;
  private texto: string | undefined;
  private file: SyntaxFile | undefined;
  private secciones: Seccion[] = [];

  constructor(maeOrg: MaeOrg) {
    this.maeOrg = maeOrg;
  }

  /**
   * El resaltado de `texto`. `tocado` es lo que cambió desde el texto anterior, en posiciones de ese
   * texto: lo da el editor (los cambios que hizo de verdad, no una comparación de textos, que podría
   * colocarlos en otro sitio con el mismo resultado). Sin él, o si no cuadra con el texto anterior,
   * el documento entero.
   */
  resaltar(
    texto: string,
    tocado?: { desde: number; hasta: number; longitudAntes: number },
  ): Resaltado {
    return (tocado && this.porSeccion(texto, tocado)) || this.entero(texto);
  }

  private entero(texto: string): Resaltado {
    const r = this.maeOrg.syntax({ text: texto });
    const aUtf16 = conversorUtf8aUtf16(texto);
    this.texto = texto;
    this.file = r.file;
    this.secciones = r.sections.map((info) => ({
      info,
      inicio: aUtf16(info.start),
      fin: aUtf16(info.end),
    }));
    return { completo: true, decoraciones: decoracionesDe(r, texto, 0, 0) };
  }

  private porSeccion(
    nuevo: string,
    tocado: { desde: number; hasta: number; longitudAntes: number },
  ): Resaltado | undefined {
    const viejo = this.texto;
    if (viejo === undefined || !this.file || viejo.length !== tocado.longitudAntes)
      return undefined;
    const k = this.secciones.findIndex((x) => x.inicio <= tocado.desde && tocado.hasta <= x.fin);
    const sec = this.secciones[k];
    if (!sec) return undefined;
    const deltaUtf16 = nuevo.length - viejo.length;
    const region = nuevo.slice(sec.inicio, sec.fin + deltaUtf16);
    // Un final de línea que no es el del fichero (un «\n» suelto en uno CRLF, un «\r» en uno LF)
    // puede cambiar el final de línea de todo el fichero, que es un dato del fichero (`file`) y no de
    // la sección: mae-org (0.4.0) no lo pide entero. Se analiza entero.
    if (!finalesDeLinea(region, this.file.line_ending)) return undefined;
    const r = this.maeOrg.syntaxSection({ text: region, section: sec.info, file: this.file });
    if (!("spans" in r)) return undefined;
    const deltaBytes = bytesUtf8(region, 0, region.length) - (sec.info.end - sec.info.start);
    const decoraciones = decoracionesDe(r, region, sec.info.start, sec.inicio);
    this.texto = nuevo;
    this.secciones = this.secciones.map((x, i) =>
      i < k
        ? x
        : i === k
          ? {
              info: { ...x.info, end: x.info.end + deltaBytes },
              inicio: x.inicio,
              fin: x.fin + deltaUtf16,
            }
          : // Las de después solo se mueven en UTF-16: sus bytes (start/end) solo sirven de base de
            // sus tramos y de su largo, y los dos siguen valiendo sin moverlos.
            { info: x.info, inicio: x.inicio + deltaUtf16, fin: x.fin + deltaUtf16 },
    );
    return { completo: false, desde: sec.inicio, hasta: sec.fin + deltaUtf16, decoraciones };
  }
}
