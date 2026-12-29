// SPDX-License-Identifier: GPL-3.0-or-later
// Los avisos de arriba del centro: la misma sección, hecha en un solo sitio. Aquí solo se crea; dónde
// se pone, cuándo se quita y qué cambia después, quien la pide (app.ts).

/** Lo que va detrás del párrafo: un enlace, un botón o un texto suelto (el espacio entre los dos). */
export type NoticeItem =
  | string
  | { href: string; text: string }
  | { text: string; onClick: () => void; className?: string };

export interface TopNotice {
  id: string;
  /** "alert" en los avisos que se anuncian al aparecer. */
  role?: "alert";
  /** Con `id`, la sección se nombra con su título (aria-labelledby). */
  heading?: { text: string; id?: string };
  /** El párrafo; sin texto, queda vacío para rellenarlo después. */
  text?: string;
  items: readonly NoticeItem[];
}

export function buildTopNotice(doc: Document, notice: TopNotice): HTMLElement {
  const section = doc.createElement("section");
  section.id = notice.id;
  section.className = "preparar-cuenta";
  if (notice.role !== undefined) section.setAttribute("role", notice.role);
  if (notice.heading !== undefined) {
    const { id, text } = notice.heading;
    const h = doc.createElement("h2");
    if (id !== undefined) {
      section.setAttribute("aria-labelledby", id);
      h.id = id;
    }
    h.textContent = text;
    section.append(h);
  }
  const p = doc.createElement("p");
  if (notice.text !== undefined) p.textContent = notice.text;
  section.append(p);
  for (const item of notice.items) {
    if (typeof item === "string") {
      section.append(item);
    } else if ("href" in item) {
      const a = doc.createElement("a");
      a.className = "boton-enlace";
      a.href = item.href;
      a.textContent = item.text;
      section.append(a);
    } else {
      const b = doc.createElement("button");
      b.type = "button";
      if (item.className !== undefined) b.className = item.className;
      b.textContent = item.text;
      b.addEventListener("click", item.onClick);
      section.append(b);
    }
  }
  return section;
}
