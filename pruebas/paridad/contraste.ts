// SPDX-License-Identifier: GPL-3.0-or-later
// La auditoría de contraste de la lista de paridad (§4.4): en una página ya preparada (un escenario),
// la regla color-contrast de axe-core (WCAG 1.4.3: texto a 4,5:1, o 3:1 si es grande) y lo que axe no
// mira (WCAG 1.4.11 y 2.4.7): el borde de cada control nombrado y el contorno del foco, a 3:1 contra
// la página. Viene de la auditoría del sitio de hoy, con su lógica y sus autopruebas
// (contraste-autoprueba/): lo que axe deja sin decidir (un fondo que no es un antepasado, una forma de
// SVG, un pseudoelemento) no es un aprobado, se estima donde se pinta el texto.
//
// axe-core no es una dependencia del proyecto: PARIDAD_AXE da la ruta de un axe.min.js.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";

export interface Estimacion {
  vacio?: boolean;
  oculto?: boolean;
  ocultoPor?: string | undefined;
  sinResolver?: string;
  permitidoPor?: string | undefined;
  razon?: number;
  necesita?: number;
  frente?: string;
  fondo?: string;
}

/**
 * En la página: el contraste del texto que axe dejó sin decidir, medido donde se pinta. No se
 * suben los antepasados: document.elementsFromPoint da todo lo que hay bajo un punto del texto, de
 * arriba abajo. Desde el texto hasta la primera capa opaca, el fondo de cada capa se compone con
 * su opacidad (el de una forma de SVG es su relleno; el color del texto de SVG, también). Una
 * imagen o un degradado, un fondo de un pseudoelemento o algo pintado encima no se reducen a un
 * color: el texto queda sin resolver, que falla salvo que el escenario lo nombre, con su porqué.
 * Se queda el peor de tres puntos de cada línea de cada nodo de texto.
 */
export function estimarEnPagina({
  selectores,
  permitidos,
  ocultosPermitidos,
}: {
  /**
   * Lo que se estima: un selector, o el camino de axe a algo dentro de una sombra (el anfitrión, y
   * dentro de su shadowRoot el siguiente…): unidos con comas, el camino daba con el anfitrión entero.
   */
  selectores: (string | string[])[];
  permitidos: string[];
  ocultosPermitidos: string[];
}): Estimacion[] {
  type Color = [number, number, number, number];
  // rgb()/rgba() en 0-255, o color(srgb r g b / a) en 0-1 (lo que da color-mix()); "none" es
  // transparente; lo demás se rechaza.
  const rgba = (c: string): Color => {
    if (c === "none" || c === "transparent") return [0, 0, 0, 0];
    const n = (c.match(/[\d.]+/g) ?? []).map(Number);
    if (c.startsWith("color(srgb"))
      return [(n[0] ?? 0) * 255, (n[1] ?? 0) * 255, (n[2] ?? 0) * 255, n[3] ?? 1];
    if (!c.startsWith("rgb")) throw new Error(`color sin leer: ${c}`);
    return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? 1];
  };
  const sobre = ([r, g, b, a]: Color, [R, G, B]: number[]): number[] => [
    r * a + (R ?? 0) * (1 - a),
    g * a + (G ?? 0) * (1 - a),
    b * a + (B ?? 0) * (1 - a),
  ];
  const lum = (c: number[]) => {
    const f = (v: number) => {
      const x = v / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c[0] ?? 0) + 0.7152 * f(c[1] ?? 0) + 0.0722 * f(c[2] ?? 0);
  };
  const hex = (c: number[]) =>
    "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
  const opacidad = (n: Element) => {
    let o = 1;
    for (let a: Element | null = n; a; a = a.parentElement)
      o *= Number(getComputedStyle(a).opacity);
    return o;
  };
  const FORMAS = new Set(["rect", "circle", "ellipse", "path", "polygon", "polyline"]);
  const nombre = (n: Element) =>
    n.tagName.toLowerCase() + (n.classList[0] ? "." + n.classList[0] : "");
  // Lo que pinta una capa bajo (o sobre) el texto: su color, o por qué no tiene uno.
  const pinta = (n: Element): { color: Color } | { porque: string } => {
    const cs = getComputedStyle(n);
    // Solo un pseudoelemento posicionado puede quedar bajo el texto; uno en línea (un icono junto a
    // un enlace) va al lado.
    for (const pseudo of ["::before", "::after"]) {
      const ps = getComputedStyle(n, pseudo);
      const pintaAlgo = rgba(ps.backgroundColor)[3] > 0 || ps.backgroundImage !== "none";
      if (ps.content !== "none" && pintaAlgo && /absolute|fixed/.test(ps.position))
        return { porque: `fondo de ${pseudo} en ${nombre(n)}` };
    }
    // Efectos que esto no modela: mezclas, filtros, sombras interiores.
    if (
      cs.mixBlendMode !== "normal" ||
      cs.filter !== "none" ||
      cs.backdropFilter !== "none" ||
      /inset/.test(cs.boxShadow)
    )
      return { porque: `mezcla, filtro o sombra interior en ${nombre(n)}` };
    if (cs.backgroundImage !== "none")
      return { porque: `${cs.backgroundImage.slice(0, 24)} en ${nombre(n)}` };
    if (n instanceof SVGElement && FORMAS.has(n.tagName.toLowerCase())) {
      if (/url\(/.test(cs.fill)) return { porque: `relleno con patrón en ${nombre(n)}` };
      const [r, g, b, a] = rgba(cs.fill);
      return { color: [r, g, b, a * Number(cs.fillOpacity) * opacidad(n)] };
    }
    const [r, g, b, a] = rgba(cs.backgroundColor);
    return { color: [r, g, b, a * opacidad(n)] };
  };

  // Todo se puede tocar (elementsFromPoint se salta pointer-events: none) y se desplaza al momento: con
  // un desplazamiento suave, lo medido justo después ve la posición vieja.
  const estilo = document.createElement("style");
  estilo.textContent = "* { pointer-events: auto !important; scroll-behavior: auto !important }";
  document.head.append(estilo);
  try {
    type Caja = { left: number; top: number; right: number; bottom: number };
    // La parte visible de una caja: recortada por cada antepasado que recorta, y por la ventana.
    const visible = (el: Element, r: DOMRect): Caja | null => {
      let v: Caja = {
        left: Math.max(r.left, 0),
        top: Math.max(r.top, 0),
        right: Math.min(r.right, innerWidth),
        bottom: Math.min(r.bottom, innerHeight),
      };
      for (let a = el.parentElement; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
        const b = a.getBoundingClientRect();
        v = {
          left: Math.max(v.left, b.left),
          top: Math.max(v.top, b.top),
          right: Math.min(v.right, b.right),
          bottom: Math.min(v.bottom, b.bottom),
        };
      }
      return v.right - v.left >= 1 && v.bottom - v.top >= 1 ? v : null;
    };
    // Lo trae a la vista como lo haría quien lee: cada antepasado que se desplaza, el más cercano
    // primero, y luego la ventana (scrollIntoView se para en un antepasado con overflow: hidden, y un
    // nodo escalado por una transformación se desplaza en sus propios píxeles, sin escalar).
    const revelar = (el: Element) => {
      for (let a = el.parentElement; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (!/auto|scroll/.test(cs.overflowY + " " + cs.overflowX)) continue;
        const b = a.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const sy = b.height ? a.offsetHeight / b.height : 1;
        const sx = b.width ? a.offsetWidth / b.width : 1;
        a.scrollTop += (r.top - b.top - Math.max(0, (b.height - r.height) / 2)) * sy;
        a.scrollLeft += (r.left - b.left - Math.max(0, (b.width - r.width) / 2)) * sx;
      }
      const r = el.getBoundingClientRect();
      window.scrollBy({
        left: r.left + r.width / 2 - innerWidth / 2,
        top: r.top + r.height / 2 - innerHeight / 2,
        behavior: "instant",
      });
    };
    const nodosDeTexto = (raiz: Node) => {
      const w = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
      const out: Node[] = [];
      while (w.nextNode()) if (w.currentNode.textContent?.trim()) out.push(w.currentNode);
      return out;
    };
    const medir = (el: Element, puedeDesplazar: boolean): Estimacion | null => {
      const permitidoPor = permitidos.find((s) => el.matches(s));
      const sinResolver = (porque: string): Estimacion => ({ sinResolver: porque, permitidoPor });
      const campo = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      if (puedeDesplazar) revelar(el);
      // Se muestrea en los glifos del propio elemento: sus nodos de texto (o, si no tiene, los de
      // dentro). Lo que hay bajo un glifo cuenta, también lo de dentro (un hijo que pinta una caja
      // bajo el texto); un icono al lado nunca está bajo un glifo. Cada glifo lo pinta el dueño de su
      // nodo de texto: color, opacidad y tamaño, los suyos.
      let lineas: { rect: DOMRect; dueno: Element }[];
      if (campo) {
        lineas = [{ rect: el.getBoundingClientRect(), dueno: el }];
      } else {
        const propios = [...el.childNodes].filter((t) => t.nodeType === 3 && t.textContent?.trim());
        const textos = propios.length ? propios : nodosDeTexto(el);
        lineas = textos.flatMap((t) => {
          const rango = document.createRange();
          rango.selectNodeContents(t);
          const dueno = t.parentElement;
          return dueno ? [...rango.getClientRects()].map((rect) => ({ rect, dueno })) : [];
        });
        lineas = lineas.filter(({ rect }) => rect.width > 0 && rect.height > 0);
      }
      if (lineas.length === 0) return sinResolver("texto sin pintar");
      // Tres puntos en la parte visible de cada línea de cada nodo: un trozo malo en medio se
      // muestrea como el primero y el último.
      const puntos: { x: number; y: number; dueno: Element }[] = [];
      for (const { rect, dueno } of lineas) {
        const v = visible(el, rect);
        if (!v) continue;
        for (const f of [0.25, 0.5, 0.75])
          puntos.push({ x: v.left + (v.right - v.left) * f, y: (v.top + v.bottom) / 2, dueno });
      }
      let peor: Estimacion | null = null;
      for (const { x, y, dueno } of puntos) {
        const cs = getComputedStyle(dueno);
        const esSvg = dueno instanceof SVGElement;
        const [r, g, b, a] = rgba(esSvg ? cs.fill : cs.color);
        const alfa = a * (esSvg ? Number(cs.fillOpacity) : 1) * opacidad(dueno);
        const tam = parseFloat(cs.fontSize);
        const necesita = tam >= 24 || (tam >= 18.66 && Number(cs.fontWeight) >= 700) ? 3 : 4.5;
        const pila = document.elementsFromPoint(x, y);
        const en = pila.findIndex((n) => n === dueno || dueno.contains(n));
        if (en < 0) continue;
        for (const n of pila.slice(0, en)) {
          const p = pinta(n);
          if ("porque" in p || p.color[3] > 0) return sinResolver(`tapado por ${nombre(n)}`);
        }
        const capas: Color[] = [];
        for (const n of pila.slice(en)) {
          const p = pinta(n);
          if ("porque" in p) return sinResolver(p.porque);
          capas.push(p.color);
          if (p.color[3] >= 1) break;
        }
        let fondo: number[] = [255, 255, 255]; // el lienzo, debajo de todo
        for (const c of capas.reverse()) fondo = sobre(c, fondo);
        const frente = sobre([r, g, b, alfa], fondo);
        const [hi, lo] = [lum(frente), lum(fondo)].sort((p, q) => q - p);
        const razon = ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
        if (!peor || razon / necesita < (peor.razon ?? 0) / (peor.necesita ?? 1))
          peor = { razon, necesita, frente: hex(frente), fondo: hex(fondo) };
      }
      // Sin ningún punto: a la vista solo desplazando o, ya desplazado, fuera de la ventana o
      // recortado. Falla salvo que el escenario lo nombre en `ocultos`, con su porqué.
      if (!peor) {
        if (!puedeDesplazar) return null;
        return { oculto: true, ocultoPor: ocultosPermitidos.find((s) => el.matches(s)) };
      }
      return peor;
    };

    const resolver = (s: string | string[]): Element | null => {
      if (!Array.isArray(s)) return document.querySelector(s);
      let raiz: ParentNode | null = document;
      let el: Element | null = null;
      for (const paso of s) {
        el = raiz?.querySelector(paso) ?? null;
        if (!el) return null;
        raiz = el.shadowRoot;
      }
      return el;
    };
    const elementos = selectores.map(resolver);
    // Una primera pasada sin desplazar, para medir lo que está bajo el puntero mientras lo está; el
    // resto se trae a la vista después.
    // Un diálogo modal abierto (el nuestro, o el de Web Awesome en su sombra) deja todo lo demás
    // inerte y tras su velo: no se presenta, y lo de detrás no se mide (como lo de dentro de [inert]).
    const modales: Element[] = [...document.querySelectorAll("dialog")].filter((d) =>
      d.matches(":modal"),
    );
    for (const host of document.querySelectorAll("wa-dialog[open]")) {
      const d = host.shadowRoot?.querySelector("dialog");
      if (d?.matches(":modal")) modales.push(host);
    }
    const detrasDeModal = (el: Element): boolean =>
      modales.length > 0 && !modales.some((m) => m.contains(el));
    const resultados = elementos.map((el): Estimacion | null => {
      if (!el) return { sinResolver: "no se encuentra el elemento" };
      const campo = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      if (!campo && !el.textContent.trim()) return { vacio: true };
      if (detrasDeModal(el)) return { oculto: true, ocultoPor: "detrás de un diálogo modal" };
      return medir(el, false);
    });
    return resultados.map((r, i) => {
      const el = elementos[i];
      return (
        r ??
        (el
          ? (medir(el, true) ?? { oculto: true })
          : { sinResolver: "no se encuentra el elemento" })
      );
    });
  } finally {
    estilo.remove();
  }
}

export interface Problema {
  objetivo: string;
  problema: string;
}

/** En la página: los bordes de los controles, el contorno del foco y el texto sobre velos sobre imágenes. */
export async function noTextoEnPagina({
  controles,
  anillo,
  velos,
}: {
  controles: string[];
  anillo: string | null;
  velos: string[];
}): Promise<Problema[]> {
  // Como en estimarEnPagina: rgb() en 0-255, o color(srgb ...) en 0-1.
  const rgb = (c: string): number[] => {
    const n = (c.match(/[\d.]+/g) ?? []).map(Number);
    if (c.startsWith("color(srgb"))
      return [(n[0] ?? 0) * 255, (n[1] ?? 0) * 255, (n[2] ?? 0) * 255, ...n.slice(3)];
    if (!c.startsWith("rgb")) throw new Error(`color sin leer: ${c}`);
    return n;
  };
  const lum = ([r = 0, g = 0, b = 0]: number[]) => {
    const f = (v: number) => {
      const x = v / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const razon = (a: number[], b: number[]) => {
    const [x = 0, y = 0] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const pagina = rgb(getComputedStyle(document.body).backgroundColor);
  const problemas: Problema[] = [];
  for (const sel of controles) {
    const els = [...document.querySelectorAll(sel)];
    if (els.length === 0) problemas.push({ objetivo: sel, problema: "nada coincide" });
    for (const el of els) {
      const cs = getComputedStyle(el);
      if (parseFloat(cs.borderTopWidth) === 0 || cs.borderTopStyle === "none") {
        problemas.push({ objetivo: sel, problema: "sin borde" });
      } else {
        const c = rgb(cs.borderTopColor);
        if (c.length === 4 && (c[3] ?? 1) < 1)
          problemas.push({ objetivo: sel, problema: `borde translúcido ${cs.borderTopColor}` });
        else if (razon(c, pagina) < 3)
          problemas.push({
            objetivo: sel,
            problema: `borde ${cs.borderTopColor} a ${razon(c, pagina).toFixed(2)}:1`,
          });
      }
    }
  }
  for (const sel of velos) {
    const els = [...document.querySelectorAll(sel)];
    if (els.length === 0) problemas.push({ objetivo: sel, problema: "nada coincide" });
    for (const el of els) {
      const cs = getComputedStyle(el);
      const [r = 0, g = 0, b = 0, a = 1] = rgb(cs.backgroundColor);
      if (cs.backgroundImage !== "none") {
        problemas.push({
          objetivo: sel,
          problema: `el velo es una imagen o un degradado: ${cs.backgroundImage.slice(0, 40)}`,
        });
        continue;
      }
      const texto = rgb(cs.color);
      for (const debajo of [
        [255, 255, 255],
        [0, 0, 0],
      ]) {
        const fondo = debajo.map((u, i) => ([r, g, b][i] ?? 0) * a + u * (1 - a));
        if (razon(texto, fondo) < 4.5)
          problemas.push({
            objetivo: sel,
            problema: `texto sobre el velo sobre ${debajo[0] ? "blanco" : "negro"}: ${razon(texto, fondo).toFixed(2)}:1`,
          });
      }
    }
  }
  if (anillo) {
    const el = document.querySelector(anillo);
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) {
      problemas.push({ objetivo: anillo, problema: "nada coincide" });
    } else {
      el.focus();
      await new Promise((r) => setTimeout(r, 300));
      const cs = getComputedStyle(el);
      if (cs.outlineStyle === "none" || parseFloat(cs.outlineWidth) < 1)
        problemas.push({ objetivo: anillo, problema: "sin contorno con el foco" });
      else if (razon(rgb(cs.outlineColor), pagina) < 3)
        problemas.push({
          objetivo: anillo,
          problema: `contorno del foco ${cs.outlineColor} a ${razon(rgb(cs.outlineColor), pagina).toFixed(2)}:1`,
        });
    }
  }
  return problemas;
}

/**
 * Se mide cuando nada de la página se está animando. Una espera fija midió un aparecer a medias en
 * una CI lenta; una animación que acaba puede empezar otra, así que se mira otra vez hasta que no
 * quede ninguna, y una que no acaba es un error, no una medida a medias (autoprueba: fading-in,
 * never-settles).
 */
export async function asentar(page: Page, limiteMs = 10000): Promise<void> {
  const fin = Date.now() + limiteMs;
  for (;;) {
    const vivas = await page.evaluate(
      async (ms) => {
        const v = document.getAnimations().filter((a) => a.playState === "running" || a.pending);
        if (v.length === 0) return 0;
        await Promise.race([
          Promise.all(
            v.map((a) =>
              a.finished.catch(() => {
                /* una cancelada también acaba */
              }),
            ),
          ),
          new Promise((r) => setTimeout(r, ms)),
        ]);
        return v.length;
      },
      Math.max(1, fin - Date.now()),
    );
    if (vivas === 0) return;
    if (Date.now() >= fin)
      throw new Error(`aún se anima tras ${String(limiteMs)} ms (${String(vivas)} animación(es))`);
  }
}

export interface Opciones {
  /** Bordes de controles a 3:1 (selectores). */
  controles?: string[];
  /** El elemento cuyo contorno de foco se mide (selector). */
  anillo?: string;
  /** Texto sobre un velo sobre una imagen (selectores). */
  velos?: string[];
  /** Selector → porqué: texto que no se puede medir y se admite (tapado, sobre una imagen). */
  sinResolver?: Record<string, string>;
  /** Selector → porqué: texto fuera de la vista o recortado que se admite. */
  ocultos?: Record<string, string>;
  /** Selectores que se dan a la estimación directamente (autopruebas). */
  estimar?: string[];
  /**
   * Hay algo abierto encima de la página (la búsqueda, un diálogo), con su porqué: lo que queda tapado
   * por ello no se lee y no se mide. Se cuenta aparte; cualquier otro texto sin decidir sigue fallando.
   */
  superposicion?: string;
}

export interface Resultado {
  fallos: string[];
  indecisos: number;
  ocultos: number;
  medidos: number;
  /** Texto tapado por la superposición abierta, sin medir. */
  tapados: number;
}

let axe: string | null = null;
function codigoDeAxe(): string {
  if (axe !== null) return axe;
  const ruta = process.env["PARIDAD_AXE"];
  if (!ruta) throw new Error("falta PARIDAD_AXE: la ruta de un axe.min.js (axe-core 4.x)");
  axe = readFileSync(ruta, "utf8");
  return axe;
}
export const hayAxe = () => Boolean(process.env["PARIDAD_AXE"]);

/** Audita la página tal como está (ya preparada y asentada por quien llama). */
export async function auditar(page: Page, o: Opciones = {}): Promise<Resultado> {
  for (const [k, v] of [
    ["sinResolver", o.sinResolver],
    ["ocultos", o.ocultos],
  ] as const)
    if (v !== undefined && (typeof v !== "object" || Array.isArray(v)))
      throw new Error(`\`${k}\` tiene que dar, para cada selector, su porqué`);
  // El foco se mide como lo ve quien usa el teclado: con la página en modo teclado, un focus() de un
  // guion casa con :focus-visible (tras un clic, no).
  if (o.anillo) await page.keyboard.press("Shift");
  // Lo no textual, antes de axe: el foco del anillo no debe cambiar lo que mide axe después.
  const problemas = await page.evaluate(noTextoEnPagina, {
    controles: o.controles ?? [],
    anillo: o.anillo ?? null,
    velos: o.velos ?? [],
  });
  await page.addScriptTag({ content: codigoDeAxe() });
  type Nodo = {
    /** Un selector por elemento; dentro de una sombra, el camino (anfitrión, y dentro, el siguiente). */
    target: (string | string[])[];
    html: string;
    any: { data?: { contrastRatio?: number; fgColor?: string; bgColor?: string } }[];
  };
  const r = await page.evaluate(() =>
    (
      window as unknown as {
        axe: {
          run: (
            d: Document,
            o: object,
          ) => Promise<{ violations: { nodes: Nodo[] }[]; incomplete: { nodes: Nodo[] }[] }>;
        };
      }
    ).axe.run(document, { runOnly: ["color-contrast"], resultTypes: ["violations", "incomplete"] }),
  );
  const describir = (n: Nodo) =>
    `${n.target.map((t) => (Array.isArray(t) ? t.join(" >>> ") : t)).join(" ")}  "${(/>([^<]{1,30})/.exec(n.html) ?? [])[1] ?? ""}"`;
  const fallos = r.violations.flatMap((v) =>
    v.nodes.map((n) => {
      const d = n.any[0]?.data ?? {};
      return `${String(d.contrastRatio)}:1 ${String(d.fgColor)} sobre ${String(d.bgColor)}  ${describir(n)}`;
    }),
  );
  // Lo que axe no pudo decidir no es un aprobado: se estima, y por debajo del umbral, falla. El texto
  // sobre una imagen no se puede estimar: falla salvo que el escenario diga por qué vale.
  const indecisos = r.incomplete.flatMap((v) => v.nodes);
  const ocultosPermitidos = Object.keys(o.ocultos ?? {});
  const estimaciones = await page.evaluate(estimarEnPagina, {
    selectores: indecisos.map((n) => n.target[0] ?? ""),
    permitidos: Object.keys(o.sinResolver ?? {}),
    ocultosPermitidos,
  });
  let ocultos = 0;
  let medidos = 0;
  let tapados = 0;
  const sinMedir: string[] = [];
  const juzgar = (e: Estimacion, que: string, directa: boolean) => {
    if (e.vacio) {
      if (directa) fallos.push(`estimación: ${que} no tiene texto que medir`);
      return;
    }
    if (e.oculto) {
      ocultos++;
      if (!e.ocultoPor) sinMedir.push(que);
      return;
    }
    if (e.razon !== undefined) medidos++;
    if (e.sinResolver !== undefined) {
      if (!directa && o.superposicion && e.sinResolver.startsWith("tapado por ")) tapados++;
      else if (directa || !e.permitidoPor) fallos.push(`sin decidir (${e.sinResolver})  ${que}`);
    } else if (e.razon !== undefined && e.razon < (e.necesita ?? 4.5)) {
      fallos.push(
        `~${e.razon.toFixed(2)}:1 (estimado) ${String(e.frente)} sobre ${String(e.fondo)}  ${que}`,
      );
    }
  };
  indecisos.forEach((n, i) => {
    const e = estimaciones[i];
    if (e) juzgar(e, describir(n), false);
  });
  fallos.push(...problemas.map((p) => `no texto  ${p.objetivo}  ${p.problema}`));
  // Una autoprueba puede dar elementos a la estimación directamente, para lo que hoy axe no deja sin decidir.
  if (o.estimar?.length) {
    const directas = await page.evaluate(estimarEnPagina, {
      selectores: o.estimar,
      permitidos: [],
      ocultosPermitidos,
    });
    directas.forEach((e, i) => {
      juzgar(e, o.estimar?.[i] ?? "", true);
    });
  }
  // El texto sin medir falla salvo que `ocultos` lo nombre.
  if (sinMedir.length)
    fallos.push(
      `ocultos  ${String(sinMedir.length)} texto(s) sin decidir fuera de la vista o recortados, sin nombrar en \`ocultos\`: ${sinMedir.join("; ")}`,
    );
  return { fallos, indecisos: indecisos.length, ocultos, medidos, tapados };
}

/** El veredicto de una auditoría, como lo dan las autopruebas. */
export function veredicto(
  r: Resultado | { error: string },
): "pass" | "fail" | "unresolved" | "error" {
  if ("error" in r) return "error";
  if (r.fallos.some((f) => f.startsWith("sin decidir ("))) return "unresolved";
  return r.fallos.length ? "fail" : "pass";
}
/** Si el veredicto vino de la estimación (para las autopruebas con via: estimate). */
export function porEstimacion(r: Resultado | { error: string }): boolean {
  if ("error" in r) return false;
  return veredicto(r) === "fail" ? r.fallos.some((f) => f.startsWith("~")) : r.medidos > 0;
}
