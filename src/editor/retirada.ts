// SPDX-License-Identifier: GPL-3.0-or-later
// Una KB retirada por su operador (MAE `mae-daemon kb withdraw`, v0.14.303): MAE niega todo lo
// que la nombra con data.kind kb_withdrawn (kb/query.*, kb/join, kb/node_fetch, las rutas de adjuntos),
// y solo a quien la KB admite (a los demás, lo de siempre: not_member). La app enseña entonces una
// página fija, la misma en todas las vistas, sin más detalle: lo que haya que decir, lo dice el
// operador. `mae-daemon kb restore` la devuelve al momento: al recargar, se lee como antes.

import type { Language } from "./idioma.ts";

/** El kind de MAE. */
export const KB_WITHDRAWN = "kb_withdrawn";

/**
 * El estado de la sesión de la KB cuando kb/join o kb/node_fetch lo niegan (proveedor.ts, terminar):
 * reunirse daría lo mismo. app.ts lo reconoce por su motivo («retirada»), no por este texto.
 */
export const KB_WITHDRAWN_TEXT = "Esta KB está retirada: su operador la quitó de este servidor.";

/**
 * Si `e` es la negativa de una KB retirada: por su kind (ErrorRevision y ErrorDeLectura lo llevan en
 * kind; ErrorMae, en tipo), nunca por su texto.
 */
export function esRetirada(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const o = e as { kind?: unknown; tipo?: unknown };
  return o.kind === KB_WITHDRAWN || o.tipo === KB_WITHDRAWN;
}

/**
 * Lo que dice la página fija, y el estado de la sesión en la cabecera (`status`; en español,
 * KB_WITHDRAWN_TEXT).
 */
export const WITHDRAWN_TEXT: Readonly<
  Record<Language, { heading: string; text: string; status: string }>
> = {
  es: {
    heading: "Esta KB está retirada",
    text: "Su operador la ha quitado de este servidor. No se puede leer ni editar hasta que la devuelva.",
    status: KB_WITHDRAWN_TEXT,
  },
  en: {
    heading: "This KB has been withdrawn",
    text: "Its operator has taken it off this server. It can't be read or edited until it's restored.",
    status: "This KB has been withdrawn: its operator took it off this server.",
  },
};

/** La página fija (#kb-retirada), en `doc`: su título y su línea, nada más. */
export function paginaRetirada(doc: Document, lang: Language): HTMLElement {
  const t = WITHDRAWN_TEXT[lang];
  const sec = doc.createElement("section");
  sec.id = "kb-retirada";
  sec.className = "kb-retirada";
  sec.setAttribute("role", "alert");
  const h = doc.createElement("h1");
  h.textContent = t.heading;
  const p = doc.createElement("p");
  p.textContent = t.text;
  sec.append(h, p);
  return sec;
}
