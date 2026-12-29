// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que mide la página en cada paso de un flujo (ADR-0021), para geometria.ts. Corre DENTRO de la
// página (page.evaluate(medir)): una sola función, sin nada de fuera.
//
// - Los elementos: los controles a la vista (botones, enlaces, summary, campos, lo que tiene rol de
//   botón o de enlace, lo que se enfoca con el tabulador) y lo que flota (position: fixed o sticky) o
//   avisa (role=status, aria-live); de estos, solo los de más adentro (un contenedor no se cuenta
//   además de lo suyo).
// - De cada control: si se puede pulsar (lo que hay en el centro de su caja es él o algo suyo) y su
//   nombre accesible. Un control cuyo centro queda fuera de lo que deja ver un contenedor con
//   desplazamiento (la lista de páginas, por debajo) no se mide: no está a la vista.
// - Lo de dentro de un <details> cerrado (salvo su summary) no está a la vista: el navegador le da caja
//   aunque no lo pinte (la primera vuelta de Flujo 2 y Flujo 3 lo contó como tapado).
// - Lo que está encima a propósito: lo de dentro de un <details> abierto (salvo su summary), de un
//   <dialog> abierto o de un popover abierto; y sus equivalentes de Web Awesome (wa-details abierto,
//   wa-dialog y wa-dropdown abiertos, cuyos <details> y <dialog> están en su sombra), y lo que lleva
//   data-encima (el panel de resultados del buscador). Un wa-details cerrado, como un <details>
//   cerrado: lo de dentro, salvo sus ranuras de cabecera, no se ve.
// - El foco: lo que lo tiene, y si se ve (en la ventana, dentro de lo que recorta y sin nada encima).
// - Lo de dentro de [inert] no se cuenta (no se enfoca, no se pulsa, no se anuncia): ni los controles
//   ni lo que avisa o flota (detrás de un cajón abierto, con su velo).
// - Las capas que declare el flujo (un selector; Flujo 15, cada planta de la vista en 3D): cada
//   elemento dice en cuál está, y geometria.ts no compara los de capas distintas (que una planta se
//   proyecte sobre otra es lo que hace la vista). Dentro de una capa, y con lo de fuera, sí. Un
//   control tapado por algo de OTRA capa no cuenta como tapado (se gira la vista); por algo de la suya
//   o de fuera, sí.
import type { Medida } from "./geometria.ts";

export function medir(capas: readonly string[] = []): Medida {
  const CONTROLES =
    'button, a[href], summary, input:not([type="hidden"]), select, textarea, [role="button"], ' +
    '[role="link"], [tabindex]:not([tabindex="-1"])';
  const ancho = document.documentElement.clientWidth;
  const alto = document.documentElement.clientHeight;
  /** Un wa-details (Web Awesome): su <details> está en su sombra; lo de dentro llega por ranuras. */
  const esWaDetails = (e: Element | null): e is HTMLElement => e?.localName === "wa-details";
  /** Lo de un wa-details que se ve con él cerrado: su resumen y sus iconos (sus ranuras). */
  const ranuraDeCabecera = (e: Element): boolean =>
    ["summary", "expand-icon", "collapse-icon"].includes(e.getAttribute("slot") ?? "");
  /** Dentro de un <details> (o un wa-details) cerrado, salvo su resumen: no se pinta, aunque tenga caja. */
  const enDetallesCerrado = (el: Element): boolean => {
    for (let a: Element | null = el; a; a = a.parentElement) {
      const padre = a.parentElement;
      if (padre instanceof HTMLDetailsElement && !padre.open && a.tagName !== "SUMMARY")
        return true;
      if (esWaDetails(padre) && !padre.hasAttribute("open") && !ranuraDeCabecera(a)) return true;
    }
    return false;
  };
  const visible = (el: Element): boolean => {
    if (enDetallesCerrado(el)) return false;
    const c = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return (
      c.display !== "none" &&
      c.visibility !== "hidden" &&
      Number(c.opacity) > 0 &&
      r.width > 0 &&
      r.height > 0 &&
      r.right > 0 &&
      r.bottom > 0 &&
      r.left < ancho &&
      r.top < alto
    );
  };
  const flota = (el: Element): boolean => {
    const p = getComputedStyle(el).position;
    return p === "fixed" || p === "sticky";
  };
  const avisa = (el: Element) =>
    el.getAttribute("role") === "status" || el.hasAttribute("aria-live");
  const quien = (el: Element): string => {
    const id = el.id ? `#${el.id}` : "";
    const clase = [...el.classList]
      .slice(0, 2)
      .map((c) => `.${c}`)
      .join("");
    const texto = el.textContent.trim().replace(/\s+/g, " ").slice(0, 30);
    return `${el.tagName.toLowerCase()}${id}${clase}${texto ? ` «${texto}»` : ""}`;
  };
  /** Lo de encima a propósito que lo lleva (el más cercano): su raíz, o null si no está encima. */
  const raizEncima = (el: Element): Element | null => {
    for (let a: Element | null = el; a; a = a.parentElement) {
      const padre = a.parentElement;
      if (padre instanceof HTMLDetailsElement && padre.open && a.tagName !== "SUMMARY")
        return padre;
      if (esWaDetails(padre) && padre.hasAttribute("open") && !ranuraDeCabecera(a)) return padre;
      if (a instanceof HTMLDialogElement && a.open) return a;
      // Los de Web Awesome: su <dialog> o su desplegable, en su sombra; el anfitrión, abierto.
      if ((a.localName === "wa-dialog" || a.localName === "wa-dropdown") && a.hasAttribute("open"))
        return a;
      if (a.hasAttribute("popover") && a.matches(":popover-open")) return a;
      // Lo que se declara encima a propósito (un panel de resultados bajo el buscador).
      if (a.hasAttribute("data-encima")) return a;
    }
    return null;
  };
  const encima = (el: Element): boolean => raizEncima(el) !== null;
  // Cada raíz de encima, con un número: lo de dos distintas (un desplegable abierto y el panel del
  // buscador sobre él) no se pisa entre sí; lo de una misma, sí.
  const raices = new Map<Element, number>();
  const numeroDeRaiz = (el: Element): number | undefined => {
    const r = raizEncima(el);
    if (r === null) return undefined;
    if (!raices.has(r)) raices.set(r, raices.size);
    return raices.get(r);
  };
  const raizDe = (el: Element): { raizEncima?: number } => {
    const n = numeroDeRaiz(el);
    return n === undefined ? {} : { raizEncima: n };
  };
  /** Si el centro de la caja se ve: dentro de la ventana y de todo contenedor que recorta. */
  const centroAlaVista = (el: Element, x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= ancho || y >= alto) return false;
    for (let a = el.parentElement; a; a = a.parentElement) {
      const c = getComputedStyle(a);
      if (c.overflowX === "visible" && c.overflowY === "visible") continue;
      const r = a.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
    }
    return true;
  };
  const nombre = (el: Element): string => {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    const por = el.getAttribute("aria-labelledby");
    if (por)
      return por
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLTextAreaElement
    ) {
      const etiquetas = [...(el.labels ?? [])].map((l) => l.textContent).join(" ");
      if (etiquetas.trim()) return etiquetas;
      if ("placeholder" in el && el.placeholder) return el.placeholder;
    }
    const texto = el.textContent.trim();
    if (texto) return texto;
    const imagen = el.querySelector("img[alt]");
    if (imagen) return imagen.getAttribute("alt") ?? "";
    return el.getAttribute("title") ?? "";
  };

  const candidatos = new Set<Element>();
  // Lo de dentro de [inert] no es un control: ni se enfoca ni se pulsa ni lo anuncia un lector de
  // pantalla (las plantas de contexto con una enfocada).
  for (const el of document.querySelectorAll(CONTROLES))
    if (visible(el) && el.closest("[inert]") === null) candidatos.add(el);
  for (const el of document.querySelectorAll("body *"))
    if ((flota(el) || avisa(el)) && visible(el) && el.closest("[inert]") === null)
      candidatos.add(el);
  const hojas = [...candidatos].filter(
    (el) => ![...candidatos].some((o) => o !== el && el.contains(o)),
  );
  const elementosDeCapa: Element[] = [];
  const capaDe = (el: Element): number | undefined => {
    if (capas.length === 0) return undefined;
    const c = el.closest(capas.join(", "));
    if (c === null) return undefined;
    if (!elementosDeCapa.includes(c)) elementosDeCapa.push(c);
    return elementosDeCapa.indexOf(c);
  };
  const elementos = hojas.flatMap((el) => {
    const r = el.getBoundingClientRect();
    const capa = capaDe(el);
    const control = el.matches(CONTROLES);
    // Un enlace que parte su línea: el centro de su caja cae entre sus trozos; se pulsa por el primero.
    const primera = getComputedStyle(el).display === "inline" ? el.getClientRects()[0] : undefined;
    const p0 = primera ?? r;
    const cx = p0.left + p0.width / 2;
    const cy = p0.top + p0.height / 2;
    // Fuera de la ventana por un lado, y sin un contenedor que lo recorte (una barra que se desplaza de
    // lado esconde lo suyo a propósito): se mide igual, para decirlo.
    const recortado = (): boolean => {
      for (let a = el.parentElement; a; a = a.parentElement) {
        if (getComputedStyle(a).overflowX === "visible") continue;
        const c = a.getBoundingClientRect();
        if (r.left < c.left - 1 || r.right > c.right + 1) return true;
      }
      return false;
    };
    const enContenedor = recortado();
    const fueraDeLado = (r.left < -1 || r.right > ancho + 1) && !enContenedor;
    // Lo que un contenedor con desplazamiento deja fuera de la vista no está a la vista: un control,
    // y también lo que avisa (un role=status que la pasada de contraste, al desplazar para medir,
    // dejaba bajo la cabecera, recortado: flujo 15).
    if (!fueraDeLado && !centroAlaVista(el, cx, cy)) return [];
    let pulsable: boolean | null = null;
    // Lo que no toma el puntero (pointer-events: none) no se pulsa con él, y no se juzga si algo lo tapa:
    // es del teclado (un botón de la vista en 3D desde la PR #1213 de MAE: el clic va al lienzo, que elige
    // lo dibujado). Su foco sí se mira, abajo (focoOculto).
    if (control && getComputedStyle(el).pointerEvents !== "none") {
      const hit = document.elementFromPoint(cx, cy);
      const suyo =
        hit !== null &&
        (hit === el || el.contains(hit) || (hit instanceof HTMLLabelElement && hit.control === el));
      // Lo que tapa a propósito (un desplegable abierto, un diálogo) a lo de debajo no es un fallo: se
      // cierra y queda a la vista. Lo demás que tapa, sí (el 27/11: la columna del centro sobre el botón).
      const tapaAProposito = hit !== null && !suyo && !encima(el) && encima(hit);
      // Lo de otra capa (otra planta, proyectada delante) tampoco: se gira la vista.
      const capaDelQueTapa = hit === null ? undefined : capaDe(hit);
      const otraCapa =
        !suyo && capa !== undefined && capaDelQueTapa !== undefined && capaDelQueTapa !== capa;
      // Una forma SVG que no es un rectángulo (una cuña del grafo, un anillo): el centro de su caja puede
      // caer fuera de ella, sobre el <svg> o un contenedor suyo. Lo que hay ahí es su fondo, no algo
      // que la tape: no se juzga. (Una caja HTML, en su centro, siempre es ella o lo que la tapa.)
      const fondoDeLaForma = el instanceof SVGElement && hit !== null && !suyo && hit.contains(el);
      pulsable = tapaAProposito || otraCapa || fondoDeLaForma ? null : suyo;
    }
    // Lo que se ve de su caja: recortada por sus contenedores con desplazamiento (lo que queda fuera de
    // uno no se pinta, y no pisa nada: la pasada de contraste desplaza y dejaba el panel de las plantas
    // bajo la cabecera, recortado).
    const vista = { x: r.left, y: r.top, d: r.right, b: r.bottom };
    for (let a = el.parentElement; a; a = a.parentElement) {
      const c = getComputedStyle(a);
      if (c.overflowX === "visible" && c.overflowY === "visible") continue;
      const q = a.getBoundingClientRect();
      vista.x = Math.max(vista.x, q.left);
      vista.y = Math.max(vista.y, q.top);
      vista.d = Math.min(vista.d, q.right);
      vista.b = Math.min(vista.b, q.bottom);
    }
    return [
      {
        quien: quien(el),
        caja: { x: r.left, y: r.top, d: r.right, b: r.bottom },
        cajaVisible: vista,
        encima: encima(el),
        ...raizDe(el),
        control,
        pulsable,
        nombre: control ? nombre(el) : "",
        recortado: enContenedor,
        ...(capa === undefined ? {} : { capa }),
      },
    ];
  });
  const h1 = [...document.querySelectorAll("h1")].filter(
    (h) => getComputedStyle(h).display !== "none",
  ).length;
  // El foco: lo que lo tiene (no el body), si se ve y nada lo tapa entero (WCAG 2.4.11). Se mira en dos
  // puntos: cerca de su borde de arriba (en lo alto, si es largo) y en su centro. Uno basta: una pieza
  // girada (un paralelogramo, como las de un armario en la vista en 3D) puede no tener nada suyo junto
  // al borde de arriba de su caja. Un campo dentro de un control compuesto (el editor) cuenta como suyo.
  // Si está tapado, se dice qué lo tapa.
  const activo = document.activeElement;
  let foco: Medida["foco"] = null;
  if (activo !== null && activo !== document.body && activo !== document.documentElement) {
    const r = activo.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const puntos = [r.top + Math.min(r.height / 2, 10), r.top + r.height / 2];
    const hits = puntos.map((cy) => ({ cy, hit: document.elementFromPoint(cx, cy) }));
    const suyo = (hit: Element | null) =>
      hit !== null && (hit === activo || activo.contains(hit) || hit.contains(activo));
    // Lo de otra capa encima (un nombre de la vista en 3D sobre su lienzo enfocado) no lo tapa: la misma
    // regla que para pulsar (se proyecta encima a propósito, y el anillo del foco sigue a la vista).
    const capaDelActivo = capaDe(activo);
    const deOtraCapa = (hit: Element | null) =>
      hit !== null &&
      capaDelActivo !== undefined &&
      capaDe(hit) !== undefined &&
      capaDe(hit) !== capaDelActivo;
    const aLaVista =
      visible(activo) &&
      hits.some(({ cy, hit }) => centroAlaVista(activo, cx, cy) && (suyo(hit) || deOtraCapa(hit)));
    const tapa = hits[0]?.hit;
    foco = {
      quien:
        aLaVista || tapa === null || tapa === undefined || suyo(tapa)
          ? quien(activo)
          : `${quien(activo)} (encima: ${quien(tapa)})`,
      aLaVista,
    };
  }
  // Lo que se sale por la derecha (lo de más arriba de cada rama), para decir qué desborda.
  const sale = [...document.querySelectorAll("body *")].filter((el) => {
    const c = getComputedStyle(el);
    return c.display !== "none" && el.getBoundingClientRect().right > ancho + 1;
  });
  // Y el texto que se sale de una caja que cabe (una palabra larga sin dónde partirse): la caja es
  // la culpable, aunque no se salga ella.
  const desbordaTexto = [...document.querySelectorAll("body *")].filter((el) => {
    const c = getComputedStyle(el);
    if (c.display === "none" || c.overflowX !== "visible") return false;
    const r = el.getBoundingClientRect();
    return r.right <= ancho + 1 && r.left + el.scrollWidth > ancho + 1;
  });
  // Lo que sale: lo de más arriba de cada rama. El texto que se sale: lo de más adentro (sus
  // contenedores también «se salen» por él).
  const fuera = [
    ...sale.filter((el) => !sale.some((o) => o !== el && o.contains(el))),
    ...desbordaTexto.filter((el) => !desbordaTexto.some((o) => o !== el && el.contains(o))),
  ]
    .slice(0, 6)
    .map(quien);
  return {
    anchoVentana: ancho,
    anchoDocumento: document.documentElement.scrollWidth,
    elementos,
    h1,
    foco,
    fuera,
  };
}
