// SPDX-License-Identifier: GPL-3.0-or-later
// La línea bajo el título de una página, la misma en la vista de solo lectura y en la publicada:
// las propiedades que pide la portada de la KB (valor-enlace.ts), con su valor, y los valores que nombran
// otra cosa como enlaces. Recibe el documento para poder probarse sin navegador.
import { propertyLabel } from "./meta-pagina.ts";
import { REPO_BASE_KEY, baseRepoValida, lineaMeta, metaKeys } from "./valor-enlace.ts";

/**
 * La línea (<p class="meta-propiedades">) de una página, o null si no hay nada que enseñar.
 * `pageProps`: las propiedades de la página; `homeProps`: las de la portada de la KB (de ella salen qué
 * propiedades se enseñan y la base de la forja); `hrefDe`: la dirección de una página de la KB.
 */
export function buildMetaLine(
  doc: Document,
  pageProps: Readonly<Record<string, string>>,
  homeProps: Readonly<Record<string, string>> | undefined,
  hrefDe: (nodo: string) => string,
): HTMLElement | null {
  const props = lineaMeta(pageProps, metaKeys(homeProps), {
    hrefDe,
    baseRepo: baseRepoValida(homeProps?.[REPO_BASE_KEY]),
  });
  if (props.length === 0) return null;
  const el = <K extends keyof HTMLElementTagNameMap>(
    etiqueta: K,
    texto?: string,
  ): HTMLElementTagNameMap[K] => {
    const e = doc.createElement(etiqueta);
    if (texto !== undefined) e.textContent = texto;
    return e;
  };
  const linea = el("p");
  linea.className = "meta-propiedades";
  for (const { clave, valor } of props) {
    const item = el("span");
    item.className = "meta-propiedad";
    item.dataset["clave"] = clave;
    // Como en la línea del editor (meta-pagina.ts): «Clave: valor», el valor en <em>, aislado.
    let v: HTMLElement;
    if (valor.href === undefined) v = el("bdi", valor.texto);
    else {
      // Aislado (bdi): un texto de derecha a izquierda no descoloca lo de al lado.
      const a = el("a");
      a.append(el("bdi", valor.texto));
      a.href = valor.href;
      // A la forja: aparte, sin decirle de dónde se viene.
      if (valor.externo === true) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      v = a;
    }
    const em = el("em");
    em.append(v);
    item.append(`${propertyLabel(clave)}: `, em);
    linea.append(item);
  }
  return linea;
}
