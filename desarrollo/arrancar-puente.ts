// SPDX-License-Identifier: GPL-3.0-or-later
// Arranca el puente de desarrollo contra el demonio del entorno, hasta Ctrl-C:
// scripts/entorno.sh puente. Solo admite páginas del servidor de Vite del entorno.
import { abrirComo, huellaEditor, puertoPuente, puertoVite } from "./entorno.ts";
import { arrancarPuente, origenesDeVite } from "./puente.ts";

const origenes = origenesDeVite(puertoVite());
const puente = await arrancarPuente({
  puerto: puertoPuente(),
  origenes,
  abrir: abrirComo,
  identidad: huellaEditor,
});
console.log(
  `puente en ws://127.0.0.1:${String(puente.puerto)}/<editor>, para ${origenes.join(" y ")}`,
);
for (const senal of ["SIGINT", "SIGTERM"] as const) {
  process.once(senal, () => {
    void puente.cerrar().then(() => process.exit(0));
  });
}
