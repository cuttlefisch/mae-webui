// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que dice el editor de la clave para firmar (clave-barra.ts, el desplegable de la cabecera; y los
// errores de abrirla, del SharedWorker: clave-trabajador.ts, llavero.ts). En un sitio: lo usan la
// interfaz y las pruebas de los flujos (ADR-0021), y es lo que se traduce.
//
// En los dos idiomas de la interfaz (el inglés, por omisión). El idioma lo
// pone la carcasa (useKeyLanguage, con el elegido); la página de la clave y el SharedWorker se quedan
// en el de omisión: no leen ningún almacén del navegador (ADR-0017: aquí solo el tipo de idioma.ts, y
// pruebas/unidad/construccion-clave.test.ts). Los nombres de lo exportado no cambian: los usan las
// pruebas.
import type { Language } from "./idioma.ts";
import type { MotivoOlvido } from "./llavero.ts";

/** La huella, corta: lo que se reconoce de ella a simple vista. */
export const huellaCorta = (huella: string): string =>
  huella.length > 15 ? `${huella.slice(0, 15)}…` : huella;

export interface KeyText {
  /** Para qué es, en el desplegable de la cabecera sin la clave en este navegador. */
  queEs: string;
  etiquetaCopia: string;
  /** El botón que abre el selector de ficheros (file-picker.ts), y lo que dice sin ninguno. */
  elegirCopia: string;
  ningunFichero: string;
  ayudaCopia: string;
  etiquetaFrase: string;
  ayudaFrase: string;
  obligatorio: string;
  faltaCopia: string;
  faltaFrase: string;
  /** mae-crypto «open»: la frase no es, o la copia está alterada (no se distingue). */
  fraseNoAbre: string;
  noEsCopia: string;
  noSeLee: string;
  demasiadoGrande: string;
  sinRespuesta: string;
  abriendo: string;
  noEsLaVinculada: string;
  /** Ya hay en este navegador una clave con esa huella, guardada por otra cuenta: no se pisa. */
  deOtraCuenta: string;
  sinClave: string;
  prepararla: string;
  /** textoOtraCuenta: sin la vinculada aún; y con las dos huellas (cortas). */
  otraCuentaSinVinculada: string;
  otraCuenta: (deLaCopia: string, vinculada: string) => string;
  /** Los fallos de la clave de este dispositivo (el SharedWorker, clave-trabajador.ts). */
  sinAlmacen: string;
  noEsClaveEnvuelta: string;
  sinClaveAqui: string;
  faltaCopiaOFrase: string;
  noSeGuardo: string;
  /** La cabecera: «Key ready» / «Key missing» (en el teléfono, sin el prefijo). */
  prefijo: string;
  palabraLista: string;
  palabraFalta: string;
  /** El estado: abierta (con su huella corta), en este navegador sin abrir, o sin ella. */
  abierta: (huella: string) => string;
  lista: string;
  falta: string;
  /** Lo que dice el desplegable con la clave en este navegador. */
  listaAqui: string;
  abrirDeCopia: string;
  abrir: string;
  cancelar: string;
  /** Por qué se olvidó de la memoria (llavero.ts, MotivoOlvido). */
  motivos: Readonly<Record<MotivoOlvido, string>>;
}

/** El aviso del editor cuando la cuenta no tiene clave vinculada (el flujo 13), y al volver con ella. */
export interface AccountText {
  titulo: string;
  porque: string;
  ir: string;
  /** «Tu clave está lista»: al volver de crearla (?clave-nueva), con la copia que se ofrece. */
  listaTitulo: string;
  listaTexto: string;
  listaCopia: string;
  listaCerrar: string;
}

const es: KeyText = {
  queEs:
    "En esta KB, lo que escribes se firma con tu clave: así se sabe que lo escribiste tú. " +
    "Este navegador no la tiene: ábrela con su copia y su frase (se queda aquí) o créala.",
  etiquetaCopia: "La copia de tu clave",
  elegirCopia: "Elegir el fichero de la copia",
  ningunFichero: "Ningún fichero elegido",
  ayudaCopia: "El fichero clave-mae-….json que descargaste como copia (suele estar en Descargas).",
  etiquetaFrase: "Su frase",
  ayudaFrase: "La que elegiste al descargar la copia.",
  obligatorio: "obligatorio",
  faltaCopia: "Elige el fichero de la copia de tu clave.",
  faltaFrase: "Escribe la frase de la copia.",
  fraseNoAbre: "La frase no abre esta copia, o la copia está alterada.",
  noEsCopia:
    "Ese fichero no es la copia de una clave de mae-web. La copia es el fichero clave-mae-….json " +
    "que descargaste; una clave PGP (.asc) u otro fichero no sirven.",
  noSeLee: "No se pudo leer ese fichero. Elige la copia de tu clave otra vez.",
  demasiadoGrande:
    "Ese fichero es demasiado grande para ser la copia de una clave (la copia ocupa unos cientos de bytes).",
  sinRespuesta:
    "No hubo respuesta al abrir la clave. Vuelve a probar; si sigue, recarga la página.",
  abriendo: "Abriendo la clave…",
  noEsLaVinculada: "Esa clave no es la vinculada a tu cuenta: no se guarda en este navegador.",
  deOtraCuenta:
    "Este navegador ya guarda esa clave para otra cuenta: no se sustituye desde la tuya.",
  sinClave: "¿No tienes clave, o la perdiste?",
  prepararla: "Créala o gestiónala en «Tu clave de MAE»",
  otraCuentaSinVinculada:
    "Aún no se sabe qué clave tiene vinculada tu cuenta (la conexión no ha empezado): vuelve a probar en un momento.",
  otraCuenta: (deLaCopia, vinculada) =>
    `Esta copia es de la clave ${deLaCopia}; la vinculada a tu cuenta es ${vinculada}. ` +
    "Abre la copia de esa clave. Si la perdiste, quien administra mae-web tiene que desvincularla para que crees otra.",
  sinAlmacen:
    "Este navegador no puede guardar la clave (sin IndexedDB, o sin sesión): entra con tu cuenta y vuelve a probar.",
  noEsClaveEnvuelta: "Lo que llegó no es una clave envuelta de mae-web: no se guarda.",
  sinClaveAqui: "Este navegador no tiene esa clave de tu cuenta.",
  faltaCopiaOFrase: "Falta la copia de la clave o su frase.",
  noSeGuardo:
    "La clave está abierta, pero este navegador no pudo guardarla: otro día habrá que abrirla otra vez con su copia.",
  prefijo: "Clave ",
  palabraLista: "lista",
  palabraFalta: "ausente",
  abierta: (h) => `Clave abierta (${h})`,
  lista: "Tu clave está en este navegador: se abre sola al editar.",
  falta: "Sin tu clave en este navegador: lo que escribas espera.",
  listaAqui:
    "Lo que escribes se firma con la clave de este navegador, sin preguntarte nada. Su copia y olvidarla, en «Tu clave de MAE».",
  abrirDeCopia: "Abrir mi clave con su copia",
  abrir: "Abrir",
  cancelar: "Cancelar",
  motivos: {
    pedido: "Clave olvidada.",
    inactividad: "Clave cerrada tras 15 minutos sin editar: se abre sola al editar.",
    "doce-horas": "Clave cerrada a las 12 horas de abrirla: se abre sola al editar.",
    sesion: "Clave cerrada: la sesión acabó.",
    principal: "Clave cerrada: la sesión cambió de cuenta.",
    "otra-cuenta": "Esa clave no es la de tu cuenta.",
    borrada: "La clave se borró de este navegador.",
    sustituida: "Clave cerrada: se sustituyó por otra y ya no vale. Ábrela en «Tu clave de MAE».",
    ilegible:
      "La clave de este navegador no se pudo abrir: ábrela con su copia, o crea otra en «Tu clave de MAE».",
  },
};

const en: KeyText = {
  queEs:
    "In this KB, what you write is signed with your key: that is how it is known you wrote it. " +
    "This browser doesn't have it: open it from its backup and passphrase (it stays here), or create it.",
  etiquetaCopia: "Your key's backup",
  elegirCopia: "Choose the backup file",
  ningunFichero: "No file chosen",
  ayudaCopia: "The clave-mae-….json file you downloaded as a backup (usually in Downloads).",
  etiquetaFrase: "Its passphrase",
  ayudaFrase: "The one you chose when you downloaded the backup.",
  obligatorio: "required",
  faltaCopia: "Choose your key's backup file.",
  faltaFrase: "Write the backup's passphrase.",
  fraseNoAbre: "The passphrase doesn't open this backup, or the backup has been altered.",
  noEsCopia:
    "That file isn't the backup of a mae-web key. The backup is the clave-mae-….json file " +
    "you downloaded; a PGP key (.asc) or any other file won't do.",
  noSeLee: "That file couldn't be read. Choose your key's backup again.",
  demasiadoGrande: "That file is too big to be a key's backup (the backup is a few hundred bytes).",
  sinRespuesta:
    "There was no answer while opening the key. Try again; if it persists, reload the page.",
  abriendo: "Opening the key…",
  noEsLaVinculada: "That key isn't the one bound to your account: it isn't kept in this browser.",
  deOtraCuenta:
    "This browser already keeps that key for another account: it isn't replaced from yours.",
  sinClave: "No key, or lost it?",
  prepararla: "Create or manage it in “Your MAE key”",
  otraCuentaSinVinculada:
    "It isn't known yet which key your account has bound (the connection hasn't started): try again in a moment.",
  otraCuenta: (deLaCopia, vinculada) =>
    `This backup is of key ${deLaCopia}; the one bound to your account is ${vinculada}. ` +
    "Open that key's backup. If you lost it, whoever administers mae-web has to unbind it so you can create another.",
  sinAlmacen:
    "This browser can't keep the key (no IndexedDB, or not signed in): sign in and try again.",
  noEsClaveEnvuelta: "What arrived isn't a wrapped mae-web key: it isn't kept.",
  sinClaveAqui: "This browser doesn't have that key of your account.",
  faltaCopiaOFrase: "The key's backup or its passphrase is missing.",
  noSeGuardo:
    "The key is open, but this browser couldn't keep it: another day you'll have to open it from its backup again.",
  prefijo: "Key ",
  palabraLista: "ready",
  palabraFalta: "missing",
  abierta: (h) => `Key open (${h})`,
  lista: "Your key is in this browser: it opens by itself when you edit.",
  falta: "Your key isn't in this browser: what you write waits.",
  listaAqui:
    "What you write is signed with this browser's key, without asking you anything. Its backup, and forgetting it, are in “Your MAE key”.",
  abrirDeCopia: "Open my key from its backup",
  abrir: "Open",
  cancelar: "Cancel",
  motivos: {
    pedido: "Key forgotten.",
    inactividad: "Key closed after 15 minutes without editing: it opens by itself when you edit.",
    "doce-horas": "Key closed 12 hours after opening it: it opens by itself when you edit.",
    sesion: "Key closed: the session ended.",
    principal: "Key closed: the session changed account.",
    "otra-cuenta": "That key isn't your account's.",
    borrada: "The key was deleted from this browser.",
    sustituida: "Key closed: it was replaced and no longer works. Open “Your MAE key”.",
    ilegible:
      "This browser's key couldn't be opened: open it from its backup, or create another in “Your MAE key”.",
  },
};

const cuentaEs: AccountText = {
  titulo: "Termina de preparar tu cuenta",
  porque:
    "Para editar aquí, lo que escribes se firma con tu clave, y tu cuenta aún no tiene ninguna. " +
    "Se crea con un clic, se queda en este navegador, y vuelves aquí.",
  ir: "Crear mi clave",
  listaTitulo: "Tu clave está lista",
  listaTexto:
    "Se queda en este navegador y firma lo que escribes sin preguntarte nada. Una copia es opcional: " +
    "sin ella, si se borran los datos de este navegador, creas otra clave con un clic y un administrador desvincula la anterior.",
  listaCopia: "Descargar una copia",
  listaCerrar: "Ahora no",
};

const cuentaEn: AccountText = {
  titulo: "Finish setting up your account",
  porque:
    "To edit here, what you write is signed with your key, and your account has none yet. " +
    "It takes one click, it stays in this browser, and you come back here.",
  ir: "Create my key",
  listaTitulo: "Your key is ready",
  listaTexto:
    "It stays in this browser and signs what you write without asking you anything. A backup is optional: " +
    "without one, if this browser's data is cleared, you create a new key in one click and an administrator unbinds the old one.",
  listaCopia: "Download a backup",
  listaCerrar: "Not now",
};

export const KEY_TEXT: Readonly<Record<Language, KeyText>> = { es, en };
export const ACCOUNT_TEXT: Readonly<Record<Language, AccountText>> = { es: cuentaEs, en: cuentaEn };

let keyLanguage: Language = "en";

/** El idioma de TEXTOS_CLAVE y TEXTOS_CUENTA: lo pone la carcasa con el elegido (uiLanguage()). */
export function useKeyLanguage(l: Language): void {
  keyLanguage = l;
}

/** Un objeto con las claves de `por.en` que lee, cada vez, las del idioma de ahora. */
function delIdioma<T extends object>(por: Readonly<Record<Language, T>>): T {
  const o = {} as T;
  for (const k of Object.keys(por.en) as (keyof T)[])
    Object.defineProperty(o, k, { enumerable: true, get: () => por[keyLanguage][k] });
  return Object.freeze(o);
}

export const TEXTOS_CLAVE: KeyText = delIdioma(KEY_TEXT);

/**
 * La copia abre una clave que no es la vinculada a tu cuenta. Con las dos huellas (cortas), y qué hacer.
 * Empieza siempre igual (MENSAJE_OTRA_CUENTA, llavero.ts).
 */
export function textoOtraCuenta(base: string, deLaCopia: string, vinculada?: string): string {
  const cual =
    vinculada === undefined
      ? TEXTOS_CLAVE.otraCuentaSinVinculada
      : TEXTOS_CLAVE.otraCuenta(huellaCorta(deLaCopia), huellaCorta(vinculada));
  return `${base} ${cual}`;
}

/**
 * Si un texto parece la copia de una clave (el sobre v1 de mae-crypto: un objeto JSON con su versión y la
 * huella de la clave): lo que se mira en la pestaña antes de mandarlo a abrir, para decir en seguida que
 * un fichero no es una copia. mae-crypto lo comprueba todo después.
 */
export function pareceCopia(texto: string): boolean {
  let v: unknown;
  try {
    v = JSON.parse(texto);
  } catch {
    return false;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return o["v"] === 1 && typeof o["fingerprint"] === "string";
}

/**
 * Lo que dice la página de la clave (clave-vista.ts). La página no lee el idioma elegido (no toca ningún
 * almacén del navegador, ADR-0017): sale en el de omisión, como su HTML.
 */
export interface KeyPageText {
  forgotOnLeave: string;
  forgotIdle: (minutes: number) => string;
  /** Lo que estaba en curso se canceló porque la clave se olvidó sola (`why`). */
  forgotStep: (why: string) => string;
  bound: string;
  bindNeedsSession: string;
  signInToBind: string;
  creating: string;
  /** Lo mismo cuando la página la crea sola (auto-key.ts): sin hablar de claves. */
  autoCreating: string;
  binding: string;
  created: (fingerprint: string) => string;
  /** Mientras se espera el alta en `kb`; con `minutes`, lo más que tarda (MAE_WEB_ESPERA_ALTA_MIN). */
  waiting: (kb: string, minutes?: number) => string;
  /**
   * Pasada la espera: sin `minutes`, que se vuelva a comprobar en un rato; y a quién escribir: `contact`
   * (MAE_WEB_CONTACTO_ACCESO), o quien envió el enlace. Nunca «el propietario»: el alta la da la
   * sincronización de los grupos.
   */
  waitingStopped: (minutes?: number, contact?: string) => string;
  checking: string;
  /** No se conecta otra vez: una página de la KB está abierta en otra pestaña (se perdería lo suyo). */
  otherTabOpen: string;
  /** Mientras se espera: la clave de la sesión se revocó; se mira si la cuenta tiene otra. */
  keyReplacedChecking: string;
  /** Mientras se espera: la cuenta ya no tiene clave vinculada; se deja de esperar. */
  keyNoLongerBound: string;
  goingBack: string;
  boundElsewhere: (fingerprint: string) => string;
  /** Lo mismo, cuando el demonio deja sustituirla aquí (replace-key.ts). */
  boundElsewhereReplace: (fingerprint: string) => string;
  replacing: string;
  /** El enlace tras reauthentication_required o mfa_required (step-up.ts). */
  confirmIdentity: string;
  /** Antes del enlace: por qué hace falta. */
  confirmFirst: string;
  /** Lo mismo, cuando la de antes ya se quitó y falta vincular la nueva. */
  confirmAfterRemoved: string;
  /** Otra pestaña tiene el cerrojo de la clave (la está creando). */
  otherTabCreating: string;
  encrypting: string;
  downloaded: (name: string) => string;
  forgottenHere: string;
  chooseFile: string;
  openingCopy: string;
  tooBig: string;
  opened: (fingerprint: string) => string;
}

const paginaEs: KeyPageText = {
  forgotOnLeave: "La clave se olvidó de esta página al salir",
  forgotIdle: (m) => `La clave se olvidó de esta página tras ${String(m)} minutos sin actividad`,
  forgotStep: (por) => `${por}: lo que estaba en curso se canceló. Vuelve a probar.`,
  bound: "Vinculada a tu cuenta.",
  bindNeedsSession: "Crear la clave necesita la entrada con tu cuenta (la sesión del servidor).",
  signInToBind: "Entra con tu cuenta para crear tu clave.",
  creating: "Creando tu clave…",
  autoCreating: "Preparando este navegador para firmar tus cambios…",
  binding: "Vinculándola a tu cuenta…",
  created: (h) =>
    `Tu clave está lista: creada, guardada en este navegador y vinculada a tu cuenta. Su huella es ${h}.`,
  waiting: (kb, m) =>
    `Tu clave está vinculada. El acceso a ${kb} llegará por sí solo en unos minutos` +
    `${m === undefined ? "" : ` (hasta ${String(m)})`}; esta página lo comprueba sola.`,
  waitingStopped: (m, c) =>
    "Sigue sin acceso. " +
    (m === undefined
      ? "Pulsa «Comprobar otra vez» dentro de un rato; si sigue igual, "
      : `Si han pasado más de ${String(m)} ${m === 1 ? "minuto" : "minutos"}, `) +
    (c === undefined
      ? "pide a quien te envió el enlace que revise tus grupos."
      : `escribe a ${c} con el enlace y pide que revisen tus grupos.`),
  checking: "Comprobando…",
  keyReplacedChecking:
    "La clave de este navegador se sustituyó o se quitó (aquí, en otro navegador o un administrador). " +
    "Comprobando si tu cuenta tiene otra…",
  keyNoLongerBound:
    "Tu cuenta ya no tiene esta clave vinculada: se sustituyó o se quitó. Crea otra abajo, o abre con " +
    "su copia la que tengas.",
  otherTabOpen:
    "Hay una página de esta KB abierta en otra pestaña, y conectar otra vez la cerraría: guarda una copia " +
    "de lo que escribiste allí, cierra esa pestaña y pulsa «Comprobar otra vez».",
  goingBack: "Ya tienes acceso: volviendo a la KB…",
  boundElsewhere: (h) =>
    `Tu cuenta está vinculada a otra clave (${h}), que no está en este navegador. Ábrela con su copia, abajo. ` +
    "Si la perdiste, un administrador la desvincula y aquí creas otra.",
  boundElsewhereReplace: (h) =>
    `Tu cuenta está vinculada a otra clave (${h}), que no está en este navegador. Ábrela con su copia, abajo, ` +
    "o sustitúyela por una nueva.",
  replacing: "Quitando la clave de antes…",
  confirmIdentity: "Confirmar que eres tú",
  confirmFirst: "Cambiar la clave de tu cuenta pide confirmar que eres tú.",
  confirmAfterRemoved:
    "La clave de antes ya se quitó. Para vincular la nueva, confirma que eres tú; al volver, créala aquí.",
  otherTabCreating: "Otra pestaña está creando tu clave: espera a que acabe.",
  encrypting: "Cifrando la copia…",
  downloaded: (n) =>
    `Copia descargada: ${n} (en tu carpeta de descargas). Muévela a un sitio seguro y tuyo.`,
  forgottenHere: "Tu clave ya no está en este navegador.",
  chooseFile: "Elige el fichero de la copia.",
  openingCopy: "Abriendo la copia…",
  tooBig: "El fichero pasa de 64 KiB: no es una copia de una clave.",
  opened: (h) => `Copia abierta y guardada en este navegador. La huella de la clave es ${h}.`,
};

const paginaEn: KeyPageText = {
  forgotOnLeave: "The key was forgotten from this page when you left",
  forgotIdle: (m) =>
    `The key was forgotten from this page after ${String(m)} minutes without activity`,
  forgotStep: (why) => `${why}: what was in progress was cancelled. Try again.`,
  bound: "Bound to your account.",
  bindNeedsSession: "Creating your key needs you signed in with your account (the server session).",
  signInToBind: "Sign in with your account to create your key.",
  creating: "Creating your key…",
  autoCreating: "Setting up this browser to sign your edits…",
  binding: "Binding it to your account…",
  created: (h) =>
    `Your key is ready: created, kept in this browser and bound to your account. Its fingerprint is ${h}.`,
  waiting: (kb, m) =>
    `Your key is bound. Access to ${kb} arrives by itself within a few minutes` +
    `${m === undefined ? "" : ` (up to ${String(m)})`}; this page checks for it.`,
  waitingStopped: (m, c) =>
    "Still no access. " +
    (m === undefined
      ? "Press “Check again” in a while; if nothing changes, "
      : `If more than ${String(m)} ${m === 1 ? "minute has" : "minutes have"} passed, `) +
    (c === undefined
      ? "ask whoever sent you the link for access."
      : `write to ${c} with the link and ask them to check your groups.`),
  checking: "Checking…",
  keyReplacedChecking:
    "This browser's key was replaced or removed (here, in another browser, or by an administrator). " +
    "Checking whether your account has another…",
  keyNoLongerBound:
    "Your account no longer has this key bound: it was replaced or removed. Create a new one below, or " +
    "open the one you have from its backup.",
  otherTabOpen:
    "A page of this KB is open in another tab, and connecting again would close it: save a copy of " +
    "what you wrote there, close that tab and press “Check again”.",
  goingBack: "You have access: going back to the KB…",
  boundElsewhere: (h) =>
    `Your account is bound to another key (${h}), which isn't in this browser. Open it from its backup, below. ` +
    "If you lost it, an administrator unbinds it and you create a new one here.",
  boundElsewhereReplace: (h) =>
    `Your account is bound to another key (${h}), which isn't in this browser. Open it from its backup, below, ` +
    "or replace it with a new one.",
  replacing: "Removing the old key…",
  confirmIdentity: "Confirm it's you",
  confirmFirst: "Changing your account's key needs you to confirm it's you.",
  confirmAfterRemoved:
    "The old key is already removed. To bind the new one, confirm it's you; when you're back, create it here.",
  otherTabCreating: "Another tab is creating your key: wait for it to finish.",
  encrypting: "Encrypting the backup…",
  downloaded: (n) =>
    `Backup downloaded: ${n} (in your downloads folder). Move it somewhere safe and yours.`,
  forgottenHere: "Your key is no longer in this browser.",
  chooseFile: "Choose the backup file.",
  openingCopy: "Opening the backup…",
  tooBig: "The file is over 64 KiB: it isn't a key's backup.",
  opened: (h) => `Backup opened and kept in this browser. The key's fingerprint is ${h}.`,
};

export const KEY_PAGE_TEXT: Readonly<Record<Language, KeyPageText>> = {
  es: paginaEs,
  en: paginaEn,
};

export const TEXTOS_PAGINA_CLAVE: KeyPageText = delIdioma(KEY_PAGE_TEXT);

/** El aviso del editor cuando la cuenta no tiene clave vinculada (el flujo 13, paso 1), y al volver. */
export const TEXTOS_CUENTA: AccountText = delIdioma(ACCOUNT_TEXT);
