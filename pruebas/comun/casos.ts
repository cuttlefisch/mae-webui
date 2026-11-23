// SPDX-License-Identifier: GPL-3.0-or-later
// Cuántos casos saca cada propiedad de fast-check, y su semilla, para toda la ejecución (setupFiles de
// vitest). FC_VECES=<n> multiplica los casos de todas: las canalizaciones de una MR corren con más, para
// que lo que se escapa a una sola muestra se vea antes de fusionar y no por suerte en main.
// FC_SEED=<semilla> repite una ejecución, todas las propiedades incluidas. Sin ella, la semilla es
// nueva cada vez: una propiedad afirma solo lo que el código garantiza, así que una
// semilla nueva solo encuentra fallos de verdad.
import fc from "fast-check";

export const VECES = Math.max(1, Math.floor(Number(process.env["FC_VECES"] ?? "1")) || 1);

/** `n` casos, por FC_VECES. */
export const veces = (n: number): number => n * VECES;

const semilla = process.env["FC_SEED"];
fc.configureGlobal({
  ...fc.readConfigureGlobal(),
  numRuns: veces(100),
  ...(semilla ? { seed: Number(semilla) } : {}),
});
