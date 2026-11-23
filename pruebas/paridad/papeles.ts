// SPDX-License-Identifier: GPL-3.0-or-later
// Los papeles de color de los diagramas (P-113, P-114): para cada papel de la lista de paridad, la
// propiedad propia (custom property) con la que el motor lo pinta. Cada motor declara los suyos
// (PARIDAD_PAPELES, un JSON con las mismas claves); por omisión, los de la referencia.
import { readFileSync } from "node:fs";

export const PAPELES = [
  "tinta",
  "fondo",
  "borde",
  "nodo",
  "linea",
  "contorno",
  "resalte",
  "bloqueo",
  "zonaAzul",
] as const;
export type Papel = (typeof PAPELES)[number];

const REFERENCIA: Record<Papel, string> = {
  tinta: "--diagrama-tinta",
  fondo: "--diagrama-fondo",
  borde: "--diagrama-borde",
  nodo: "--diagrama-nodo",
  linea: "--diagrama-linea",
  contorno: "--diagrama-contorno",
  resalte: "--diagrama-resalte",
  bloqueo: "--diagrama-bloqueo",
  zonaAzul: "--diagrama-zona-azul",
};

export function papeles(): Record<Papel, string> {
  const f = process.env["PARIDAD_PAPELES"];
  if (!f) return REFERENCIA;
  return {
    ...REFERENCIA,
    ...(JSON.parse(readFileSync(f, "utf8")) as Partial<Record<Papel, string>>),
  };
}

/** Los papeles del grafo (P-55, P-68): las notas, la actual, sus vecinas, las visitadas, las aristas. */
export const PAPELES_GRAFO = ["nota", "actual", "vecina", "visitada", "arista"] as const;
export type PapelGrafo = (typeof PAPELES_GRAFO)[number];

const REFERENCIA_GRAFO: Record<PapelGrafo, string> = {
  nota: "--chord-ink",
  actual: "--chord-accent",
  vecina: "--chord-neighbour",
  visitada: "--chord-visited",
  arista: "--chord-edge",
};

export function papelesDelGrafo(): Record<PapelGrafo, string> {
  const f = process.env["PARIDAD_PAPELES_GRAFO"];
  if (!f) return REFERENCIA_GRAFO;
  return {
    ...REFERENCIA_GRAFO,
    ...(JSON.parse(readFileSync(f, "utf8")) as Partial<Record<PapelGrafo, string>>),
  };
}
