// SPDX-License-Identifier: GPL-3.0-or-later
// La columna izquierda (app.html, #paginas), como la del sitio de Quartz: el título de la KB; el
// buscador (un wa-input con nuestra lupa) y, a su lado, un solo icono de tema con su menú (el modo y la
// paleta: los botones de MAE, vendor/mae-sitio/router.js, por fuera y con sus ids); el explorador
// (explorador.ts) con «Nueva página» en su fila; y un pie pequeño.
//
// El filtro es uno, el de aquí: lo usan el explorador y la vista del índice (vista-indice.ts). Se
// calma (debounce): con 1.600 páginas no se repinta en cada tecla. Lo escrito busca además en el
// texto de las páginas (buscar.ts, su panel); el modo lector, junto al tema (modo-lector.ts).
import { crearIcono } from "../componentes/iconos.ts";
import { clicPropio } from "./enrutador.ts";
import { firstShown, mountExplorer, type Explorer, type Grouped } from "./explorador.ts";
import { mountSearch } from "./buscar.ts";
import { uiLanguage } from "./idioma.ts";
import { mountReaderMode } from "./modo-lector.ts";
import { ACCENT_IDS, LEFT_TEXT, type LeftText } from "./textos-izquierda.ts";

/** Los textos de la columna, en el idioma de la interfaz. */
export const leftText = (): LeftText => LEFT_TEXT[uiLanguage()];

/** Lo que tarda el filtro en repintar tras la última tecla: menos de lo que se nota al leer. */
export const FILTER_SETTLE_MS = 120;

/** `f`, llamada `ms` después de la última vez; `flush` la llama ya si hay una pendiente. */
export function debounce(
  f: () => void,
  ms: number,
  timers: Pick<typeof globalThis, "setTimeout" | "clearTimeout"> = globalThis,
): { (): void; flush(): void; cancel(): void } {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    pending = undefined;
    f();
  };
  const d = () => {
    if (pending !== undefined) timers.clearTimeout(pending);
    pending = timers.setTimeout(run, ms);
  };
  d.flush = () => {
    if (pending === undefined) return;
    timers.clearTimeout(pending);
    run();
  };
  d.cancel = () => {
    if (pending !== undefined) timers.clearTimeout(pending);
    pending = undefined;
  };
  return d;
}

const byId = (doc: Document, id: string): HTMLElement | null => doc.getElementById(id);

/**
 * Los textos fijos de la columna, del catálogo. Antes de montar el tema de MAE (themeControls): su
 * menú toma su nombre del botón de la paleta y los de los acentos de #mae-theme al montarse.
 */
export function setLeftColumnText(doc: Document = document): void {
  const t = leftText();
  const filter = byId(doc, "filtro");
  if (filter) {
    filter.setAttribute("placeholder", t.searchPlaceholder);
    const label = filter.querySelector('[slot="label"]');
    if (label) label.textContent = t.searchLabel;
    if (!filter.querySelector('[slot="start"]')) {
      const lupa = crearIcono("buscar", doc);
      lupa.setAttribute("slot", "start");
      filter.prepend(lupa);
    }
  }
  const box = byId(doc, "mae-theme");
  if (box) {
    box.setAttribute("data-default-label", t.defaultAccent);
    for (const a of ACCENT_IDS) box.setAttribute(`data-accent-${a}`, t.accents[a]);
  }
  const toggle = byId(doc, "mae-mode-toggle");
  if (toggle) {
    const icon = toggle.querySelector(".mae-mode-icon");
    toggle.replaceChildren(...(icon ? [icon] : []), doc.createTextNode(t.darkMode));
  }
  const palette = byId(doc, "mae-palette-button");
  if (palette) palette.textContent = t.palette;
  const themeButton = byId(doc, "tema-boton");
  if (themeButton) {
    themeButton.setAttribute("aria-label", t.themeButton);
    themeButton.title = t.themeButton;
  }
  const explorer = byId(doc, "plegar-explorador");
  if (explorer) {
    const label = doc.createElement("span");
    label.textContent = t.explorer;
    explorer.replaceChildren(label, crearIcono("abajo", doc));
  }
  const newPage = byId(doc, "nueva-pagina");
  if (newPage) {
    const label = doc.createElement("span");
    label.textContent = t.newPage;
    newPage.replaceChildren(crearIcono("mas", doc), label);
  }
  const review = byId(doc, "pie-revision");
  if (review) review.textContent = t.review;
  const version = byId(doc, "pie-version");
  if (version) version.textContent = shortVersion(appVersion());
}

declare const __MAE_WEB_VERSION__: unknown;

/** La versión de esta construcción (el commit de la imagen; «desarrollo» sin él). */
export function appVersion(): string {
  return typeof __MAE_WEB_VERSION__ === "string" ? __MAE_WEB_VERSION__ : "desarrollo";
}

/** Para el pie, como la del sitio («v0.0.38»): un commit, sus 8 primeras cifras; otra cosa, tal cual. */
export function shortVersion(v: string): string {
  const s = v.trim();
  return /^[0-9a-f]{40}$/i.test(s) ? s.slice(0, 8) : s;
}

/** El modo de la página ahora (el que puso MAE, o el del sistema si aún no hay). */
function isDark(doc: Document): boolean {
  const m = doc.documentElement.getAttribute("data-mode");
  if (m !== null) return m === "dark";
  try {
    return matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/**
 * El icono del tema (un sol, o una luna en oscuro, como en Quartz) y su menú: dentro, los dos botones
 * de MAE (el modo y la paleta), que siguen siendo suyos. Si el componente de MAE no se montó
 * (#mae-theme sigue oculto), no hay icono: sin controles, nunca rotos.
 */
export function mountThemeMenu(doc: Document = document): () => void {
  const button = byId(doc, "tema-boton");
  const panel = byId(doc, "tema-panel");
  const box = byId(doc, "mae-theme");
  const wrap = byId(doc, "tema-caja");
  if (!button || !panel || !box || !wrap) return () => undefined;
  if (box.hidden) {
    wrap.hidden = true;
    return () => undefined;
  }
  const ac = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(
    t: HTMLElement | Document,
    type: K,
    f: (e: HTMLElementEventMap[K]) => void,
  ) => {
    t.addEventListener(type, f as EventListener, { signal: ac.signal });
  };
  const paintIcon = () => {
    button.replaceChildren(crearIcono(isDark(doc) ? "tema" : "sol", doc), crearIcono("abajo", doc));
  };
  paintIcon();
  // El modo cambia por el botón de MAE, por el sistema o en otra pestaña: se mira el atributo.
  const watcher = new MutationObserver(paintIcon);
  watcher.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
  const isOpen = () => !panel.hidden;
  const open = () => {
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    byId(doc, "mae-mode-toggle")?.focus();
  };
  const close = (refocus: boolean) => {
    if (!isOpen()) return;
    // El menú de las paletas de MAE, si estaba abierto, se cierra con él (Escape es suyo).
    const menu = byId(doc, "mae-palette-menu");
    if (menu && !menu.hidden) byId(doc, "mae-palette-button")?.click();
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (refocus) button.focus();
  };
  on(button, "click", () => {
    if (isOpen()) close(false);
    else open();
  });
  on(wrap, "keydown", (e) => {
    if (e.key !== "Escape" || !isOpen()) return;
    // Dentro del menú de MAE, Escape cierra su menú (lo hace él); fuera, el nuestro.
    if (e.target instanceof Element && e.target.closest(".mae-menu")) return;
    e.preventDefault();
    close(true);
  });
  on(doc, "pointerdown", (e) => {
    if (isOpen() && !(e.target instanceof Node && wrap.contains(e.target))) close(false);
  });
  on(wrap, "focusout", (e) => {
    const to = e.relatedTarget;
    if (isOpen() && to instanceof Node && !wrap.contains(to)) close(false);
  });
  wrap.hidden = false;
  return () => {
    ac.abort();
    watcher.disconnect();
  };
}

/** El filtro compartido: su texto (calmado) y quién lo escucha. */
export interface SharedFilter {
  text(): string;
  /** `f` con cada texto calmado; devuelve cómo dejar de escuchar. */
  subscribe(f: (text: string) => void): () => void;
}

export interface LeftColumn {
  explorer: Explorer;
  filter: SharedFilter;
}

/** Sigue `href` desde dentro de `inside` (el enrutador lo lleva sin recargar; el cajón se cierra). */
function follow(inside: HTMLElement, href: string): void {
  const a = inside.ownerDocument.createElement("a");
  a.href = href;
  a.hidden = true;
  inside.append(a);
  a.click();
  a.remove();
}

/** Lo que se abre con Intro en el filtro: la primera página que queda, en el orden del explorador. */
export function pageForEnter(g: Grouped | undefined): string | undefined {
  return g === undefined ? undefined : firstShown(g)?.id;
}

/** Si `el` se ve (no está en una columna plegada, en un cajón cerrado o en el modo lector). */
const isShown = (el: HTMLElement): boolean =>
  el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";

/**
 * Monta la columna: el filtro, el tema y el modo lector, el explorador y su pliegue, y el pie. Con
 * `read` (las lecturas por la sesión), también la búsqueda en el texto de las páginas.
 */
export function mountLeftColumn(
  opts: {
    hrefOf: (id: string) => string;
    reviewHref: string;
    read?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  },
  doc: Document = document,
): LeftColumn {
  const t = leftText();
  const column = byId(doc, "paginas");
  const input = byId(doc, "filtro") as (HTMLElement & { value: string | null }) | null;
  const tree = byId(doc, "nodos");
  const notice = byId(doc, "aviso");
  if (!column || !input || !tree || !notice)
    throw new Error("la columna izquierda no tiene #paginas, #filtro, #nodos o #aviso");
  mountThemeMenu(doc);
  const reader = mountReaderMode(doc);
  const explorer = mountExplorer(tree, notice, opts.hrefOf, t);
  // El panel de la búsqueda, antes que el Intro de abajo: Intro con un resultado elegido es suyo.
  const tools = column.querySelector<HTMLElement>(".fila-herramientas");
  if (opts.read && tools)
    mountSearch(
      {
        input,
        anchor: tools,
        read: opts.read,
        hrefOf: opts.hrefOf,
        go: (href) => {
          follow(column, href);
        },
        reveal: () => {
          reader.leave();
          if (!isShown(input)) byId(doc, "plegar-izq")?.click();
        },
      },
      doc,
    );

  let settled = "";
  const listeners = new Set<(text: string) => void>();
  const settle = debounce(() => {
    const now = input.value ?? "";
    if (now === settled) return;
    settled = now;
    explorer.filter(now);
    for (const f of listeners) f(now);
  }, FILTER_SETTLE_MS);
  input.addEventListener("input", settle);
  // Intro en el filtro abre la primera página que queda (con lo escrito hasta ahora, sin esperar).
  input.addEventListener("keydown", (e) => {
    const { defaultPrevented, metaKey, ctrlKey, shiftKey, altKey } = e;
    if (
      e.key !== "Enter" ||
      clicPropio({ defaultPrevented, button: 0, metaKey, ctrlKey, shiftKey, altKey })
    )
      return;
    settle.flush();
    const id = pageForEnter(explorer.grouped());
    if (id === undefined) return;
    e.preventDefault();
    follow(column, opts.hrefOf(id));
  });

  // «Explorer» pliega el árbol entero (como en Quartz).
  const fold = byId(doc, "plegar-explorador");
  fold?.addEventListener("click", () => {
    const open = fold.getAttribute("aria-expanded") !== "false";
    fold.setAttribute("aria-expanded", String(!open));
    tree.hidden = open;
  });

  const review = byId(doc, "pie-revision") as HTMLAnchorElement | null;
  if (review) review.href = opts.reviewHref;

  return {
    explorer,
    filter: {
      text: () => settled,
      subscribe(f) {
        listeners.add(f);
        return () => {
          listeners.delete(f);
        };
      },
    },
  };
}
