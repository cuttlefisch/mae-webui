// SPDX-License-Identifier: GPL-3.0-or-later
// Quien solo puede leer la versión publicada de una KB con la revisión de documentos (MAE, ADR-113
// enmienda 5): el demonio es el único que lo hace cumplir (no le da ni la colección ni los documentos
// de trabajo, y niega lo demás con este kind). El editor solo lo dice en palabras y lleva al lector:
// - la respuesta de kb/join trae published_view_only: true (antes de que llegue ningún documento);
// - session/doc_closed con reason published_view_only (le bajaron el rol, o se encendió la revisión,
//   con la sesión abierta);
// - una negativa con data.kind published_view_only.
// Las tres terminan la sesión de la KB: volver a unirse daría la misma respuesta.

/** El kind de MAE (y la razón de session/doc_closed): solo la versión publicada. */
export const PUBLISHED_VIEW_ONLY = "published_view_only";

/** Lo que se dice: el estado de la sesión de la KB, y el aviso del editor. */
export const PUBLISHED_VIEW_ONLY_TEXT =
  "En esta KB solo puedes leer la versión publicada: el editor es para quien edita.";
