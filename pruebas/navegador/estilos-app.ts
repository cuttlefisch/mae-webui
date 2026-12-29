// SPDX-License-Identifier: GPL-3.0-or-later
// Las hojas de estilo de una página de la app (app.html, clave.html), en las páginas de pruebas que
// montan su marcado: las mismas y en el mismo orden, leídas de su HTML y no copiadas a mano. Una página de
// pruebas con solo estilos.css medía una cabecera que nadie ve (sin estilos-cabecera.css): el mutante
// que quitaba el sitio de la barra de la sesión vivía.

/** Los href de las hojas de estilo de una página (su HTML), en su orden. */
export function hojasDe(paginaHtml: string): string[] {
  const doc = new DOMParser().parseFromString(paginaHtml, "text/html");
  const hojas = [...doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((l) =>
    l.getAttribute("href"),
  );
  if (hojas.length === 0 || hojas.some((h) => h === null || h === ""))
    throw new Error("una página sin hojas de estilo, o una sin href");
  return hojas as string[];
}

/**
 * Pone en <head> las hojas de estilo de la página, tras las que ya hubiera, y espera a que carguen
 * todas: una que no carga es un error, no una página sin estilos.
 */
export function ponerEstilosDe(paginaHtml: string): Promise<void> {
  return Promise.all(
    hojasDe(paginaHtml).map(
      (href) =>
        new Promise<void>((resolver, rechazar) => {
          const l = document.createElement("link");
          l.rel = "stylesheet";
          l.href = href;
          l.addEventListener("load", () => {
            resolver();
          });
          l.addEventListener("error", () => {
            rechazar(new Error(`no carga la hoja ${href}`));
          });
          document.head.append(l);
        }),
    ),
  ).then(() => undefined);
}
