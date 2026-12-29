// SPDX-License-Identifier: GPL-3.0-or-later
// «Copiar enlace» en un apartado: copia la ruta del lector del apartado (ancla.ts,
// enlaceApartado) desde su botón en la página compuesta (vista-previa.ts, copiarApartados), y lo dice
// en el botón un momento. Como «Copiar enlace» de la página (meta-pagina.ts): la API del portapapeles
// y, sin ella, la orden de copiar.
import { COPIED_MS, copyText } from "./meta-pagina.ts";

/** Selecciona `texto` en un campo de esta página y lo copia con la orden de siempre: si copió. */
function copiarSeleccionado(texto: string): boolean {
  const area = document.createElement("textarea");
  area.value = texto;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  try {
    // La orden vieja (meta-pagina.ts, WithCopyCommand): la única sin la API del portapapeles.
    return (document as unknown as { execCommand(c: string): boolean }).execCommand("copy");
  } finally {
    area.remove();
  }
}

/**
 * Copia el enlace de un apartado (enlaceApartado) desde su botón, y lo dice en él un momento
 * (COPIED_MS): «copiado» en su nombre y el signo de hecho. Si no se puede copiar, el enlace queda en
 * su título, para copiarlo a mano.
 */
export function copiarEnlaceApartado(
  enlace: string,
  boton: HTMLButtonElement,
  textos: { copySectionLink: string; sectionLinkCopied: string },
): void {
  void copyText(enlace, { clipboard: navigator.clipboard, copySelected: copiarSeleccionado }).then(
    (ok) => {
      if (!ok) {
        boton.title = enlace;
        return;
      }
      boton.dataset["copiado"] = "1";
      boton.setAttribute("aria-label", textos.sectionLinkCopied);
      setTimeout(() => {
        delete boton.dataset["copiado"];
        boton.setAttribute("aria-label", textos.copySectionLink);
      }, COPIED_MS);
    },
  );
}
