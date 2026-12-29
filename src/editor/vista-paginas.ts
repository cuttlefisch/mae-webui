// SPDX-License-Identifier: GPL-3.0-or-later
// Crear y borrar páginas desde el editor (ADR-036, enmienda 2, de MAE; el proveedor, en
// proveedor.ts): «Nueva página» en la columna de las páginas, con un diálogo que pide su título; y
// «Borrar esta página» en la columna derecha de una, con su confirmación. Lo que MAE niega se dice
// en palabras, por su kind. Todo con textContent. Los diálogos, wa-dialog (dialogos.ts); sus textos, del
// catálogo de los controles (textos-controles.ts).
import { closeDialog, openDialog } from "./dialogos.ts";
import { KIND_CLAVE_CERRADA } from "./mensajes.ts";
import { irA } from "./ir.ts";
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
      case "in_bin":
        return t.in_bin;
      case "purged":
        return t.purged;
      case "kb_read_only":
        return t.kb_read_only;
      case KIND_CLAVE_CERRADA:
        return t.openKey;
      default:
        break;
    }
    return t.failed(e.message);
  }
  return t.failed(e instanceof Error ? e.message : String(e));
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

/**
 * Cuántas páginas enlazan a una, de la respuesta de kb/query.links con direction "to" (MAE,
 * daemon/src/kb_query.rs): `links_to` son los ids distintos de las que enlazan, la misma cuenta que
 * `incoming_links` al borrar, así que no se filtra. `undefined` si no se sabe: una KB cifrada (MAE no
 * ve sus enlaces), una lectura con tope (`truncated`), o una respuesta con otra forma. Nunca 0 por no
 * saberlo. Las claves que no se usan no se miran.
 */
export function cuentaDeEnlaces(respuesta: unknown): number | undefined {
  if (typeof respuesta !== "object" || respuesta === null) return undefined;
  const r = respuesta as Record<string, unknown>;
  if (r.encryption !== "none") return undefined;
  if (typeof r.truncated !== "boolean" || r.truncated) return undefined;
  const a = r.links_to;
  if (!Array.isArray(a) || !a.every((id) => typeof id === "string")) return undefined;
  return a.length;
}

/** Lo que dice el diálogo de borrar de esa cuenta; "" si no se sabe. */
export function textoDeEnlaces(
  n: number | undefined,
  t: ControlsText["deletePage"]["incomingLinks"] = CONTROLS_TEXT[uiLanguage()].deletePage
    .incomingLinks,
): string {
  if (n === undefined) return "";
  if (n === 0) return t.none;
  if (n === 1) return t.one;
  return t.many(n);
}

/**
 * «Borrar esta página» (columna derecha): con su confirmación; borrada, al índice. Al abrir el
 * diálogo se pide `contarEnlaces` (kb/query.links), y el diálogo dice cuántas páginas enlazan a esta
 * cuando llega; si no se sabe, nada. La cuenta informa: el botón de borrar no la espera. Borrada,
 * `borrada` con el título que se confirmó (para «Deshacer», papelera.ts).
 */
export function montarBorrarPagina(
  raiz: ParentNode,
  borrar: () => Promise<void>,
  indice: string,
  pageTitle: () => string,
  contarEnlaces: () => Promise<unknown>,
  borrada: (titulo: string) => void = () => undefined,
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
  const enlaces = doc?.querySelector<HTMLElement>("#enlaces-borrar-pagina") ?? null;
  if (!boton || !aviso || !dialog || !form || !titleEl || !cancel || !confirmButton || !enlaces)
    return () => undefined;
  let vivo = true;
  // Cada apertura del diálogo lleva su número; cerrarlo lo cambia. Una cuenta que llega con otro
  // número (el diálogo ya se cerró, o se volvió a abrir) no se pinta.
  let apertura = 0;
  const olvidarCuenta = () => {
    apertura += 1;
  };
  const pintarCuenta = (n: number | undefined) => {
    const texto = textoDeEnlaces(n);
    enlaces.textContent = texto;
    enlaces.hidden = texto === "";
  };
  // Pregunta en la página (no con confirm: sus botones salen en el idioma del navegador), y dice qué
  // página sale.
  const alPulsar = () => {
    titleEl.textContent = pageTitle();
    aviso.textContent = "";
    olvidarCuenta();
    const esta = apertura;
    pintarCuenta(undefined);
    openDialog(dialog, cancel);
    let pedida: Promise<unknown>;
    try {
      pedida = contarEnlaces();
    } catch {
      return;
    }
    pedida.then(
      (r) => {
        if (vivo && esta === apertura) pintarCuenta(cuentaDeEnlaces(r));
      },
      () => undefined,
    );
  };
  const alCancelar = () => {
    olvidarCuenta();
    void closeDialog(dialog).then(() => {
      boton.focus();
    });
  };
  const alConfirmar = (ev: Event) => {
    ev.preventDefault();
    olvidarCuenta();
    // Al índice cuando el diálogo ya devolvió el foco (dialogos.ts).
    const cerrado = closeDialog(dialog);
    boton.disabled = true;
    const titulo = titleEl.textContent;
    void borrar().then(
      async () => {
        // Aunque la vista ya no esté: la página se borró.
        borrada(titulo);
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
  // Cerrado de otra forma (Esc, su botón de cerrar): wa-dialog avisa con wa-hide, el nativo con close.
  dialog.addEventListener("wa-hide", olvidarCuenta);
  dialog.addEventListener("close", olvidarCuenta);
  return () => {
    vivo = false;
    boton.removeEventListener("click", alPulsar);
    cancel.removeEventListener("click", alCancelar);
    form.removeEventListener("submit", alConfirmar);
    dialog.removeEventListener("wa-hide", olvidarCuenta);
    dialog.removeEventListener("close", olvidarCuenta);
  };
}
