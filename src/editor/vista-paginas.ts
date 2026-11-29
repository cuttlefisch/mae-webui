// SPDX-License-Identifier: GPL-3.0-or-later
// Crear y borrar páginas desde el editor (ADR-036, enmienda 2, de MAE; el proveedor, en
// proveedor.ts): «Nueva página» en la columna de las páginas, con un diálogo que pide su título; y
// «Borrar esta página» en la columna derecha de una, con su confirmación. Lo que MAE niega se dice
// en palabras, por su kind. Todo con textContent. Los diálogos, wa-dialog (dialogos.ts); sus textos, del
// catálogo de los controles (textos-controles.ts).
import { closeDialog, openDialog } from "./dialogos.ts";
import { uiLanguage } from "./idioma.ts";
import { ErrorDeLectura } from "./pestana.ts";
import { CONTROLS_TEXT, type ControlsText } from "./textos-controles.ts";

/** Lo que se dice de una negativa al crear o borrar, por su kind (y si no, su texto). */
export function textoDeNegativaPagina(
  e: unknown,
  t: ControlsText["pageRefusals"] = CONTROLS_TEXT[uiLanguage()].pageRefusals,
): string {
  if (e instanceof ErrorDeLectura) {
    switch (e.kind) {
      case "role_forbidden":
        return t.role_forbidden;
      case "invalid_transition":
        return t.invalid_transition;
      case "signature_required":
      case "signature_invalid":
        return t.signature;
      case "epoch_fenced":
        return t.epoch_fenced;
      default:
        break;
    }
    if (/abre tu clave/i.test(e.message)) return t.openKey;
    return t.failed(e.message);
  }
  return t.failed(e instanceof Error ? e.message : String(e));
}

/** Va a `url` por el enrutador de la carcasa (un clic en un enlace propio: sin recargar). */
export function irA(url: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
}

/** «Nueva página»: su botón abre el diálogo; al crearla, se va a ella. */
export function montarNuevaPagina(
  raiz: ParentNode,
  crear: (titulo: string) => Promise<string>,
  enlaceDe: (nodo: string) => string,
): void {
  const boton = raiz.querySelector<HTMLButtonElement>("#nueva-pagina");
  const dialogo = raiz.querySelector<HTMLElement>("#dialogo-nueva-pagina");
  const formulario = dialogo?.querySelector("form");
  const titulo = raiz.querySelector<HTMLInputElement>("#titulo-nueva-pagina");
  const error = raiz.querySelector<HTMLElement>("#error-nueva-pagina");
  const cancelar = raiz.querySelector<HTMLButtonElement>("#cancelar-nueva-pagina");
  const crearBoton = raiz.querySelector<HTMLButtonElement>("#crear-nueva-pagina");
  if (!boton || !dialogo || !formulario || !titulo || !error || !cancelar || !crearBoton) return;
  const callar = () => {
    error.textContent = "";
    error.hidden = true;
  };
  boton.addEventListener("click", () => {
    titulo.value = "";
    callar();
    openDialog(dialogo, titulo);
  });
  cancelar.addEventListener("click", () => {
    void closeDialog(dialogo);
  });
  formulario.noValidate = true;
  formulario.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const t = titulo.value.trim();
    if (t === "") {
      error.textContent = CONTROLS_TEXT[uiLanguage()].newPage.emptyTitle;
      error.hidden = false;
      titulo.focus();
      return;
    }
    callar();
    crearBoton.disabled = true;
    void crear(t).then(
      (id) => {
        crearBoton.disabled = false;
        // A la página nueva cuando el diálogo ya devolvió el foco (dialogos.ts).
        void closeDialog(dialogo).then(() => {
          irA(enlaceDe(id));
        });
      },
      (e: unknown) => {
        crearBoton.disabled = false;
        error.textContent = textoDeNegativaPagina(e);
        error.hidden = false;
      },
    );
  });
}

/** «Borrar esta página» (columna derecha): con su confirmación; borrada, al índice. */
export function montarBorrarPagina(
  raiz: ParentNode,
  borrar: () => Promise<void>,
  indice: string,
  pageTitle: () => string,
): () => void {
  const boton = raiz.querySelector<HTMLButtonElement>("#borrar-pagina");
  const aviso = raiz.querySelector<HTMLElement>("#borrar-pagina-aviso");
  const doc = raiz instanceof Document ? raiz : (raiz as Node).ownerDocument;
  // El diálogo está fuera de las columnas (en el documento), como el de «Nueva página».
  const dialog = doc?.querySelector<HTMLElement>("#dialogo-borrar-pagina") ?? null;
  const form = dialog?.querySelector("form") ?? null;
  const titleEl = doc?.querySelector<HTMLElement>("#titulo-borrar-pagina") ?? null;
  const cancel = doc?.querySelector<HTMLButtonElement>("#cancelar-borrar-pagina") ?? null;
  const confirmButton = doc?.querySelector<HTMLButtonElement>("#confirmar-borrar-pagina") ?? null;
  if (!boton || !aviso || !dialog || !form || !titleEl || !cancel || !confirmButton)
    return () => undefined;
  let vivo = true;
  // Pregunta en la página (no con confirm: sus botones salen en el idioma del navegador), y dice qué
  // página sale.
  const alPulsar = () => {
    titleEl.textContent = pageTitle();
    aviso.textContent = "";
    openDialog(dialog, cancel);
  };
  const alCancelar = () => {
    void closeDialog(dialog).then(() => {
      boton.focus();
    });
  };
  const alConfirmar = (ev: Event) => {
    ev.preventDefault();
    // Al índice cuando el diálogo ya devolvió el foco (dialogos.ts).
    const cerrado = closeDialog(dialog);
    boton.disabled = true;
    void borrar().then(
      async () => {
        await cerrado;
        if (vivo) irA(indice);
      },
      (e: unknown) => {
        if (!vivo) return;
        boton.disabled = false;
        aviso.textContent = textoDeNegativaPagina(e);
        boton.focus();
      },
    );
  };
  boton.addEventListener("click", alPulsar);
  cancel.addEventListener("click", alCancelar);
  form.addEventListener("submit", alConfirmar);
  return () => {
    vivo = false;
    boton.removeEventListener("click", alPulsar);
    cancel.removeEventListener("click", alCancelar);
    form.removeEventListener("submit", alConfirmar);
  };
}
