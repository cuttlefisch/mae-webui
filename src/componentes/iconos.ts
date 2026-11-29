// SPDX-License-Identifier: GPL-3.0-or-later
// Los iconos del editor y del lector (ADR-0019: componentes compartidos; del spike de UX), dibujados aquí (trazos de
// 24×24 en currentColor), sin biblioteca. El servidor los escribe como texto (svgIcono) y la página
// los crea como nodos (crearIcono): nunca pasan por innerHTML (Trusted Types).

type Icono = { trazo: string } | { texto: string };

export const ICONOS: Record<string, Icono> = {
  marca: { trazo: "M5 3h10l4 4v14H5z M15 3v4h4 M8 11h8 M8 15h8" },
  "panel-izq": { trazo: "M3 4h18v16H3z M9 4v16" },
  "panel-der": { trazo: "M3 4h18v16H3z M15 4v16" },
  atras: { trazo: "M15 18l-6-6 6-6" },
  adelante: { trazo: "M9 18l6-6-6-6" },
  negrita: { trazo: "M7 5h6a3.5 3.5 0 0 1 0 7H7z M7 12h7a3.5 3.5 0 0 1 0 7H7z" },
  cursiva: { trazo: "M10 5h8 M6 19h8 M14 5l-4 14" },
  parrafo: { trazo: "M13 4v16 M17 4v16 M19 4h-9a4 4 0 0 0 0 8h3" },
  "titulo-1": { texto: "H1" },
  "titulo-2": { texto: "H2" },
  "titulo-3": { texto: "H3" },
  lista: { trazo: "M9 6h11 M9 12h11 M9 18h11 M4.5 6h.01 M4.5 12h.01 M4.5 18h.01" },
  casilla: { trazo: "M4 4h16v16H4z M8 12l3 3 5-6" },
  tabla: { trazo: "M3 5h18v14H3z M3 10h18 M3 15h18 M10 5v14" },
  enlace: {
    trazo:
      "M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1 M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1",
  },
  formato: { trazo: "M4 7V4h16v3 M9 20h6 M12 4v16" },
  "vista-previa": {
    trazo: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  },
  tema: { trazo: "M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" },
  sol: {
    trazo:
      "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4",
  },
  abajo: { trazo: "M6 9l6 6 6-6" },
  editar: { trazo: "M4 20h4L19 9l-4-4L4 16z M14 6l4 4" },
  cerrar: { trazo: "M6 6l12 12 M18 6L6 18" },
  candado: { trazo: "M 6 11h12v9H6z M 8 11V8a4 4 0 0 1 8 0v3" },
  "candado-abierto": { trazo: "M 6 11h12v9H6z M 8 11V8a4 4 0 0 1 7.6-1.8" },
  buscar: { trazo: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4" },
  menu: { trazo: "M4 6h16 M4 12h16 M4 18h16" },
  detalles: { trazo: "M4 5h16 M4 10h10 M4 15h16 M4 20h10" },
  mas: { trazo: "M12 5v14 M5 12h14" },
  // El modo lector (un libro abierto, como el icono del de Quartz).
  lector: {
    trazo: "M2 5h6a4 4 0 0 1 4 4v11a3 3 0 0 0-3-3H2z M22 5h-6a4 4 0 0 0-4 4v11a3 3 0 0 1 3-3h7z",
  },
};

const NS = "http://www.w3.org/2000/svg";

/** El icono como texto SVG (para la página que compone el servidor). */
export function svgIcono(nombre: string): string {
  const i = ICONOS[nombre];
  if (!i) return "";
  const cuerpo =
    "trazo" in i
      ? `<path d="${i.trazo}"/>`
      : `<text x="12" y="17" text-anchor="middle" font-size="12" font-weight="700" fill="currentColor" stroke="none">${i.texto}</text>`;
  return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${cuerpo}</svg>`;
}

/** El icono como nodos del DOM. */
export function crearIcono(nombre: string, doc: Document = document): SVGSVGElement {
  const svg = doc.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 24 24",
    width: "18",
    height: "18",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
  }))
    svg.setAttribute(k, v);
  const i = ICONOS[nombre];
  if (i && "trazo" in i) {
    const p = doc.createElementNS(NS, "path");
    p.setAttribute("d", i.trazo);
    svg.append(p);
  } else if (i) {
    const t = doc.createElementNS(NS, "text");
    for (const [k, v] of Object.entries({
      x: "12",
      y: "17",
      "text-anchor": "middle",
      "font-size": "12",
      "font-weight": "700",
      fill: "currentColor",
      stroke: "none",
    }))
      t.setAttribute(k, v);
    t.textContent = i.texto;
    svg.append(t);
  }
  return svg;
}

/** Pone su icono a cada elemento con data-icono dentro de `raiz` (al principio). */
export function ponerIconos(raiz: ParentNode = document): void {
  for (const el of raiz.querySelectorAll<HTMLElement>("[data-icono]")) {
    if (el.querySelector(":scope > svg")) continue;
    el.prepend(crearIcono(el.dataset["icono"] ?? ""));
  }
}

/** Flechas, Inicio y Fin entre los botones de una barra (role=toolbar), con un solo tabindex=0. */
export function barraConTeclado(barra: HTMLElement): void {
  const botones = () =>
    [...barra.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => !b.disabled && b.offsetParent !== null,
    );
  const enfocar = (b: HTMLButtonElement | undefined) => {
    if (!b) return;
    for (const o of barra.querySelectorAll<HTMLButtonElement>("button")) o.tabIndex = -1;
    b.tabIndex = 0;
    b.focus();
  };
  const inicial = () => {
    const bs = botones();
    for (const o of barra.querySelectorAll<HTMLButtonElement>("button")) o.tabIndex = -1;
    const primero = bs[0];
    if (primero) primero.tabIndex = 0;
  };
  inicial();
  new MutationObserver(() => {
    if (!barra.contains(document.activeElement)) inicial();
  }).observe(barra, { subtree: true, attributes: true, attributeFilter: ["hidden", "disabled"] });
  barra.addEventListener("keydown", (e) => {
    const bs = botones();
    const i = bs.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const destino =
      e.key === "ArrowRight"
        ? bs[(i + 1) % bs.length]
        : e.key === "ArrowLeft"
          ? bs[(i - 1 + bs.length) % bs.length]
          : e.key === "Home"
            ? bs[0]
            : e.key === "End"
              ? bs[bs.length - 1]
              : undefined;
    if (!destino) return;
    e.preventDefault();
    enfocar(destino);
  });
}
