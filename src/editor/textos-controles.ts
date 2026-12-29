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
    /** «<título>» va a la papelera…: lo de antes y lo de después del título de la página. */
    leaves: { before: string; after: string };
    /**
     * Cuántas páginas enlazan a la que se borra (ADR-125 D2 de MAE), en el diálogo: informa, no
     * impide. Si no se sabe, el diálogo no dice nada (nunca «ninguna»).
     */
    incomingLinks: { none: string; one: string; many: (n: number) => string };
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
    /** La página está en la papelera (MAE in_bin, ADR-125): un alta o un cambio de un id borrado. */
    in_bin: string;
    /** La página se vació de la papelera (MAE purged, ADR-125 B2): ya no vuelve. */
    purged: string;
    /** La KB es de solo lectura (MAE kb_read_only). */
    kb_read_only: string;
    openKey: string;
    failed: (said: string) => string;
  };
  /** The language control (selector-idioma.ts): each name in its own language. */
  language: { label: string; names: Readonly<Record<Language, string>> };
  /** La papelera (papelera.ts): «Deshacer» tras borrar y la lista del índice. */
  bin: {
    deleted: (title: string) => string;
    undo: string;
    restore: string;
    restoreLabel: (title: string) => string;
    restoring: string;
    restored: (title: string) => string;
    open: string;
    title: (n: number) => string;
  };
  session: {
    signIn: string;
    signOut: string;
    myKbs: string;
    refreshList: string;
    thisKb: string;
    /** El estado de la sesión cuando no hay nadie dentro. */
    states: { fuera: string; terminada: string; "sin-segundo-factor": string; error: string };
    /**
     * The session's fixed messages. The shared worker says them in Spanish (it can't know the
     * screen's language); the screen says them in its own (detalleEnIdioma). The Spanish ones are
     * the very texts of oidc.ts and sesion-servidor.ts (a unit test holds them equal).
     */
    messages: { signedOut: string; ended: string; noSecondFactor: string; noServer: string };
    /** The notice over the page when the session of whoever was in it ends. */
    endedNotice: { title: string; text: string };
    /** El rol de una KB. */
    roles: Readonly<Record<string, string>>;
    /** Tras el rol, si la lee por un grupo del directorio (MAE). */
    viaDirectory: string;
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
    leaves: {
      before: "«",
      after:
        "» va a la papelera de la KB y sale de ella. Se queda allí, con su historial, hasta que la propietaria de la KB la vacíe. Puedes deshacerlo durante unos minutos, o restaurarla desde la papelera, en el índice; después solo la propietaria.",
    },
    incomingLinks: {
      none: "Ninguna página enlaza a esta.",
      one: "1 página enlaza a esta: el enlace quedará sin destino.",
      many: (n) => `${String(n)} páginas enlazan a esta: sus enlaces quedarán sin destino.`,
    },
  },
  restore: {
    title: "¿Restaurar esta versión?",
    confirm: "Restaurar",
    text: (seq, when) =>
      `La página vuelve a la versión ${String(seq)} (${when}). ` +
      "Lo de después no se pierde: queda en el historial.",
  },
  pageRefusals: {
    role_forbidden: "Solo quien edita esta KB puede crear, borrar o restaurar páginas.",
    invalid_transition:
      "Esta página tiene revisiones en la revisión de documentos: no se borra, se deroga.",
    signature: "MAE no aceptó la firma. Abre tu clave y vuelve a probar.",
    epoch_fenced: "Tu permiso en esta KB acaba de cambiar. Vuelve a probar en un momento.",
    in_bin:
      "Esta página está en la papelera de la KB. Solo la restaura la propietaria, o quien la borró poco después de borrarla.",
    purged: "Esta página se vació de la papelera de la KB: ya no se puede recuperar.",
    kb_read_only: "Esta KB es de solo lectura: no se crean, renombran ni borran páginas.",
    openKey: "Abre tu clave: en esta KB, crear, borrar o restaurar una página va firmado.",
    failed: (said) => `No se pudo: ${said}`,
  },
  language: { label: "Idioma", names: { en: "English", es: "Español" } },
  bin: {
    deleted: (t) => `«${t}» está en la papelera.`,
    undo: "Deshacer",
    restore: "Restaurar",
    restoreLabel: (t) => `Restaurar «${t}»`,
    restoring: "Restaurando…",
    restored: (t) => `«${t}» vuelve a estar en la KB.`,
    open: "Abrir",
    title: (n) => `Papelera (${String(n)})`,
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
    messages: {
      signedOut: "No has entrado. Entra para conectar.",
      ended: "La sesión terminó. Vuelve a entrar.",
      noSecondFactor:
        "Esta sesión no se abrió con segundo factor. Vuelve a entrar con tu contraseña y tu código.",
      noServer: "No se pudo saber si has entrado: el servidor no contesta.",
    },
    endedNotice: {
      title: "Tu sesión terminó",
      text: "Lo que ves puede no estar al día. Entra otra vez para seguir en esta página.",
    },
    roles: { owner: "propietaria", editor: "editora", viewer: "lectora" },
    viaDirectory: "por tu grupo",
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
    leaves: {
      before: "“",
      after:
        "” goes to the KB's bin and leaves the KB. It stays there, with its history, until the KB's owner purges it. You can undo this for a few minutes, or restore it from the bin on the index; after that, only the owner can.",
    },
    incomingLinks: {
      none: "No page links to this one.",
      one: "1 page links to this one: its link will have no target.",
      many: (n) => `${String(n)} pages link to this one: their links will have no target.`,
    },
  },
  restore: {
    title: "Restore this version?",
    confirm: "Restore",
    text: (seq, when) =>
      `The page goes back to version ${String(seq)} (${when}). ` +
      "Nothing after it is lost: it stays in the history.",
  },
  pageRefusals: {
    role_forbidden: "Only editors of this KB can create, delete or restore pages.",
    invalid_transition:
      "This page has revisions in document review: it isn't deleted, it is withdrawn.",
    signature: "MAE didn't accept the signature. Open your key and try again.",
    epoch_fenced: "Your permission in this KB has just changed. Try again in a moment.",
    in_bin:
      "This page is in the KB's bin. Only the KB's owner can restore it, or whoever deleted it shortly after deleting it.",
    purged: "This page was purged from the KB's bin: it can't be restored any more.",
    kb_read_only: "This KB is read-only: pages can't be created, renamed or deleted.",
    openKey: "Open your key: in this KB, creating, deleting or restoring a page is signed.",
    failed: (said) => `It couldn't be done: ${said}`,
  },
  language: { label: "Language", names: { en: "English", es: "Español" } },
  bin: {
    deleted: (t) => `“${t}” is in the bin.`,
    undo: "Undo",
    restore: "Restore",
    restoreLabel: (t) => `Restore “${t}”`,
    restoring: "Restoring…",
    restored: (t) => `“${t}” is back in the KB.`,
    open: "Open",
    title: (n) => `Bin (${String(n)})`,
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
    messages: {
      signedOut: "You're not signed in. Sign in to connect.",
      ended: "The session ended. Sign in again.",
      noSecondFactor:
        "This session wasn't opened with a second factor. Sign in again with your password and your code.",
      noServer: "Couldn't tell whether you're signed in: the server isn't answering.",
    },
    endedNotice: {
      title: "Your session ended",
      text: "What you see may be out of date. Sign in again to carry on from this page.",
    },
    roles: { owner: "owner", editor: "editor", viewer: "reader" },
    viaDirectory: "through your group",
    signInElsewhere: "the sign-in address isn't on this site",
    popupBlocked:
      "the browser didn't let the sign-in window open (there are unsent changes: signing in here would lose them)",
    review: "Review",
    yourKey: "Your MAE key",
  },
};

export const CONTROLS_TEXT: Readonly<Record<Language, ControlsText>> = { es, en };

/**
 * One of the session's fixed messages (`messages`, given in Spanish by the shared worker) in the
 * screen's language; any other text as it is.
 */
export function sessionMessageIn(text: string, language: Language): string {
  const fixed = CONTROLS_TEXT.es.session.messages;
  for (const k of Object.keys(fixed) as (keyof typeof fixed)[])
    if (text === fixed[k]) return CONTROLS_TEXT[language].session.messages[k];
  return text;
}
