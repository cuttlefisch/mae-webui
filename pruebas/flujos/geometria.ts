// SPDX-License-Identifier: GPL-3.0-or-later
// Las cuentas de las invariantes de cada paso de un flujo (ADR-0021), sin navegador: con las cajas y
// lo que la página midió (medir.ts), qué se pisa, qué se sale y qué no se puede pulsar. Puras: las
// prueban las unitarias (pruebas/unidad/flujos-geometria.test.ts).

/** La caja de un elemento en la ventana, en píxeles CSS. */
export interface Caja {
  x: number;
  y: number;
  /** Derecha y abajo. */
  d: number;
  b: number;
}

/** Un elemento medido: quién es (para el mensaje) y su caja. */
export interface Medido {
  quien: string;
  caja: Caja;
  /** Lo que está encima a propósito (un desplegable abierto, un diálogo): no se pisa con lo de abajo. */
  encima: boolean;
  /**
   * De qué cosa encima es (medir.ts: el desplegable, el diálogo o el panel que lo lleva, numerado): lo
   * de dos distintas no se pisa entre sí (el panel del buscador sobre la lista abierta del explorador);
   * lo de una misma, sí. Sin él, todo lo de encima es de una misma.
   */
  raizEncima?: number;
  /** Si es un control (se pulsa) y lo que dio elementFromPoint en su centro: si es él o lo suyo. */
  control: boolean;
  pulsable: boolean | null;
  /** Su nombre accesible, si es un control (vacío: no tiene). */
  nombre: string;
  /** Si lo recorta un contenedor (una barra que se desplaza de lado): lo que no se ve es suyo. */
  recortado?: boolean;
  /**
   * Lo que se ve de su caja: recortada por sus contenedores con desplazamiento. «Se pisan» compara
   * esto: lo recortado no se pinta y no pisa nada. Sin ella, la caja entera.
   */
  cajaVisible?: Caja;
  /**
   * En qué capa declarada por el flujo está (medir.ts; una planta de la vista en 3D): los de capas
   * distintas se proyectan unos sobre otros a propósito y entre sí no se pisan; los de una misma capa,
   * y con lo de fuera de las capas, sí.
   */
  capa?: number;
}

/** Lo que mide la página en un paso. */
export interface Medida {
  anchoVentana: number;
  anchoDocumento: number;
  elementos: Medido[];
  /** Cuántos h1 hay a la vista o para un lector de pantalla (no display: none). */
  h1: number;
  /** Lo de más arriba que se sale por la derecha (para decir qué, si hay desborde). */
  fuera?: string[];
  /** Lo que tiene el foco (null: nada, o el body) y si se ve: en la ventana y sin nada encima. */
  foco: { quien: string; aLaVista: boolean } | null;
}

/** Lo que se sale de la ventana por un lado (no desborda: no hay desplazamiento que lo enseñe). */
export function cortados(m: Medida, tolerancia = TOLERANCIA_PX): string[] {
  return m.elementos
    .filter(
      (e) =>
        e.recortado !== true && (e.caja.x < -tolerancia || e.caja.d > m.anchoVentana + tolerancia),
    )
    .map((e) => e.quien);
}

/** Lo que se pisa por más de esto (en los dos ejes) cuenta: un borde compartido no. */
export const TOLERANCIA_PX = 1;

export function sePisan(a: Caja, b: Caja, tolerancia = TOLERANCIA_PX): boolean {
  const x = Math.min(a.d, b.d) - Math.max(a.x, b.x);
  const y = Math.min(a.b, b.b) - Math.max(a.y, b.y);
  return x > tolerancia && y > tolerancia;
}

/** Un punto en la ventana, en píxeles CSS. */
export interface Punto {
  x: number;
  y: number;
}

/**
 * Cuánto se meten uno en otro dos polígonos convexos (las cuatro esquinas de una caja girada, en orden):
 * el menor solape de sus proyecciones sobre las normales de sus lados, 0 si alguna los separa (el
 * teorema del eje separador). Para dos cajas sin girar es el menor de sus solapes en x y en y, lo mismo
 * que mira sePisan.
 */
export function penetracion(a: readonly Punto[], b: readonly Punto[]): number {
  let menor = Number.POSITIVE_INFINITY;
  for (const poligono of [a, b])
    for (const [i, p] of poligono.entries()) {
      const q = poligono[(i + 1) % poligono.length] ?? p;
      const [nx, ny] = [q.y - p.y, p.x - q.x];
      const largo = Math.hypot(nx, ny);
      if (largo === 0) continue;
      const sobre = (s: readonly Punto[]) => s.map((v) => (v.x * nx + v.y * ny) / largo);
      const [pa, pb] = [sobre(a), sobre(b)];
      const solape =
        Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb));
      if (solape <= 0) return 0;
      menor = Math.min(menor, solape);
    }
  return Number.isFinite(menor) ? menor : 0;
}

/**
 * Si dos cajas, quizá giradas (sus esquinas), se pisan por más de la tolerancia. Lo girado (un nombre de
 * la vista en 3D a lo largo del borde de su losa) no se mide por su caja alineada a los ejes
 * (getBoundingClientRect): es más grande que él, y dos así se pisan sin que se pisen ellos.
 */
export function esquinasSePisan(
  a: readonly Punto[],
  b: readonly Punto[],
  tolerancia = TOLERANCIA_PX,
): boolean {
  return penetracion(a, b) > tolerancia;
}

export interface Problemas {
  pisan: string[];
  desborde: number;
  /** Qué se sale por la derecha, si hay desborde. */
  desbordan: string[];
  noPulsables: string[];
  sinNombre: string[];
  h1: number;
  /** El control con el foco, si no se ve (fuera de la ventana o tapado); null si se ve o no hay. */
  focoOculto: string | null;
  /** Lo que se sale de la ventana por un lado (un desplegable a medias fuera). */
  cortados: string[];
}

/**
 * Los problemas de una medida: los pares de elementos que se pisan (salvo lo que está encima a
 * propósito con lo de abajo), el desborde de lado, los controles a la vista que no se pueden pulsar
 * (algo los tapa), los que no tienen nombre accesible y el foco, si no se ve.
 */
export function problemasDe(m: Medida): Problemas {
  const pisan: string[] = [];
  const es = m.elementos;
  for (let i = 0; i < es.length; i++) {
    for (let j = i + 1; j < es.length; j++) {
      const a = es[i];
      const b = es[j];
      if (!a || !b || a.encima !== b.encima) continue;
      if (a.raizEncima !== undefined && b.raizEncima !== undefined && a.raizEncima !== b.raizEncima)
        continue;
      if (a.capa !== undefined && b.capa !== undefined && a.capa !== b.capa) continue;
      if (sePisan(a.cajaVisible ?? a.caja, b.cajaVisible ?? b.caja))
        pisan.push(`${a.quien} / ${b.quien}`);
    }
  }
  return {
    pisan,
    desborde: Math.max(0, m.anchoDocumento - m.anchoVentana),
    desbordan: m.anchoDocumento > m.anchoVentana ? (m.fuera ?? []) : [],
    noPulsables: es.filter((e) => e.control && e.pulsable === false).map((e) => e.quien),
    sinNombre: es.filter((e) => e.control && e.nombre.trim() === "").map((e) => e.quien),
    h1: m.h1,
    focoOculto: m.foco !== null && !m.foco.aLaVista ? m.foco.quien : null,
    cortados: cortados(m),
  };
}

/**
 * Si no hay ningún problema: un solo h1, ningún desborde, nada que se pise ni sin pulsar ni sin
 * nombre, y el foco, si lo tiene algo, a la vista.
 */
export function sinProblemas(p: Problemas): boolean {
  return (
    p.pisan.length === 0 &&
    p.desborde === 0 &&
    p.noPulsables.length === 0 &&
    p.sinNombre.length === 0 &&
    p.h1 === 1 &&
    p.focoOculto === null &&
    p.cortados.length === 0
  );
}
