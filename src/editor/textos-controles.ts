// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de los controles comunes: los tres diálogos de la carcasa (nueva página, restaurar una
// versión, borrar una página) y la barra de la sesión (sesion.ts), en los dos idiomas de la interfaz
// (un catálogo por área; el inglés, por omisión). El inglés tiene el tipo del
// español: no se puede olvidar un texto en uno de los dos.
//
// Solo el tipo de idioma.ts: este catálogo lo importa sesion.ts, que va también en la página de la
// clave, y esa página no lee ningún almacén del navegador (ADR-0017; pruebas/unidad/construccion-clave
// .test.ts). Quien lo usa elige el idioma (uiLanguage(), en la carcasa).
import type { Language } from "./idioma.ts";

export interface ControlsText {
  /** Lo común a los tres diálogos. */
  dialog: {
    close: string;
    cancel: string;
  };
  newPage: {
    title: string;
    titleLabel: string;
    required: string;
    create: string;
    emptyTitle: string;
  };
  deletePage: {
    title: string;
    confirm: string;
    /** «<título>» sale de la KB…: lo de antes y lo de después del título de la página. */
    leaves: { before: string; after: string };
  };
  restore: {
    title: string;
    confirm: string;
    /** El texto del diálogo: la versión y cuándo es. */
    text: (seq: number, when: string) => string;
  };
  /** Lo que se dice de una negativa al crear o borrar una página (vista-paginas.ts), por su kind. */
  pageRefusals: {
    role_forbidden: string;
    invalid_transition: string;
    signature: string;
    epoch_fenced: string;
    openKey: string;
    failed: (said: string) => string;
  };
  session: {
    signIn: string;
    signOut: string;
    myKbs: string;
    refreshList: string;
    thisKb: string;
    /** El estado de la sesión cuando no hay nadie dentro. */
    states: { fuera: string; terminada: string; "sin-segundo-factor": string; error: string };
    /** El rol de una KB. */
    roles: Readonly<Record<string, string>>;
    signInElsewhere: string;
    popupBlocked: string;
    /** Los enlaces de la KB en el menú de la cuenta. */
    review: string;
    yourKey: string;
  };
}

const es: ControlsText = {
  dialog: { close: "Cerrar", cancel: "Cancelar" },
  newPage: {
    title: "Nueva página",
    titleLabel: "Título",
    required: "(obligatorio)",
    create: "Crear",
    emptyTitle: "Escribe el título de la página.",
  },
  deletePage: {
    title: "¿Borrar esta página?",
    confirm: "Borrar",
    leaves: { before: "«", after: "» sale de la KB. Su historial se queda en MAE." },
  },
  restore: {
    title: "¿Restaurar esta versión?",
    confirm: "Restaurar",
    text: (seq, when) =>
      `La página vuelve a la versión ${String(seq)} (${when}). ` +
      "Lo de después no se pierde: queda en el historial.",
  },
  pageRefusals: {
    role_forbidden: "Solo quien edita esta KB puede crear o borrar páginas.",
    invalid_transition:
      "Esta página tiene revisiones en la revisión de documentos: no se borra, se deroga.",
    signature: "MAE no aceptó la firma. Abre tu clave y vuelve a probar.",
    epoch_fenced: "Tu permiso en esta KB acaba de cambiar. Vuelve a probar en un momento.",
    openKey: "Abre tu clave: en esta KB, crear o borrar una página va firmado.",
    failed: (said) => `No se pudo: ${said}`,
  },
  session: {
    signIn: "Entrar",
    signOut: "Salir",
    myKbs: "Mis KB",
    refreshList: "Actualizar la lista",
    thisKb: "Esta KB",
    states: {
      fuera: "No has entrado",
      terminada: "Tu sesión terminó",
      "sin-segundo-factor": "Falta el segundo factor",
      error: "Sin respuesta del servidor",
    },
    roles: { owner: "propietaria", editor: "editora", viewer: "lectora" },
    signInElsewhere: "la dirección para entrar no es de este sitio",
    popupBlocked:
      "el navegador no dejó abrir la ventana para entrar (hay cambios sin mandar: entrar aquí los perdería)",
    review: "Revisión",
    yourKey: "Tu clave de MAE",
  },
};

const en: ControlsText = {
  dialog: { close: "Close", cancel: "Cancel" },
  newPage: {
    title: "New page",
    titleLabel: "Title",
    required: "(required)",
    create: "Create",
    emptyTitle: "Write the page's title.",
  },
  deletePage: {
    title: "Delete this page?",
    confirm: "Delete",
    leaves: { before: "“", after: "” leaves the KB. Its history stays in MAE." },
  },
  restore: {
    title: "Restore this version?",
    confirm: "Restore",
    text: (seq, when) =>
      `The page goes back to version ${String(seq)} (${when}). ` +
      "Nothing after it is lost: it stays in the history.",
  },
  pageRefusals: {
    role_forbidden: "Only editors of this KB can create or delete pages.",
    invalid_transition:
      "This page has revisions in document review: it isn't deleted, it is withdrawn.",
    signature: "MAE didn't accept the signature. Open your key and try again.",
    epoch_fenced: "Your permission in this KB has just changed. Try again in a moment.",
    openKey: "Open your key: in this KB, creating or deleting a page is signed.",
    failed: (said) => `It couldn't be done: ${said}`,
  },
  session: {
    signIn: "Sign in",
    signOut: "Sign out",
    myKbs: "My KBs",
    refreshList: "Refresh the list",
    thisKb: "This KB",
    states: {
      fuera: "Not signed in",
      terminada: "Your session ended",
      "sin-segundo-factor": "Second factor missing",
      error: "No answer from the server",
    },
    roles: { owner: "owner", editor: "editor", viewer: "reader" },
    signInElsewhere: "the sign-in address isn't on this site",
    popupBlocked:
      "the browser didn't let the sign-in window open (there are unsent changes: signing in here would lose them)",
    review: "Review",
    yourKey: "Your MAE key",
  },
};

export const CONTROLS_TEXT: Readonly<Record<Language, ControlsText>> = { es, en };
