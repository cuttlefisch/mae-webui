// SPDX-License-Identifier: GPL-3.0-or-later
// La revisión de documentos de una KB: /src/editor/revision.html?kb=<kb_id> (se abre desde el índice,
// con sus mismos parámetros). Va por el servidor con la cookie de la sesión (revisiones.ts): sin
// SharedWorker y sin token en el navegador. La política de la KB aún no se puede leer (no hay método
// para ello), así que «Revisado» no se ofrece.
import { enlaceIndice, esKbValida, leerParametros } from "./parametros.ts";
import { montarHistoria, montarListaMaestra, montarRevision } from "./revision-vista.ts";

const kb = new URLSearchParams(location.search).get("kb") ?? "";
(document.getElementById("al-indice") as HTMLAnchorElement).href = enlaceIndice(
  leerParametros(location.search),
);
(document.getElementById("kb") as HTMLElement).textContent = kb;
const main = document.getElementById("revision") as HTMLElement;
if (kb === "") {
  (document.getElementById("revision-error") as HTMLElement).textContent =
    "Falta la KB: abre esta página desde el índice.";
} else if (!esKbValida(kb)) {
  (document.getElementById("revision-error") as HTMLElement).textContent =
    "KB no válida: revisa el enlace (solo minúsculas, cifras y «-»).";
} else {
  montarRevision(main, { kb });
  montarListaMaestra(main, { kb });
  montarHistoria(main, { kb });
}
