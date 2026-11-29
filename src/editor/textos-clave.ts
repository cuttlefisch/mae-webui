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

/** La huella, corta: lo que se reconoce de ella a simple vista. */
export const huellaCorta = (huella: string): string =>
  huella.length > 15 ? `${huella.slice(0, 15)}…` : huella;

export interface KeyText {
  /** Para qué es, en el desplegable con la clave cerrada. */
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
  sinRecordada: string;
  recordar: string;
  noEsLaVinculada: string;
  olvidaLaRecordada: string;
  recordadaAqui: string;
  noSeRecordo: string;
  ayudaRecordar: string;
  abrirConFrase: string;
  usarOtroFichero: string;
  olvidarCopia: string;
  copiaOlvidada: string;
  sinClave: string;
  prepararla: string;
  /** textoOtraCuenta: sin la vinculada aún; y con las dos huellas (cortas). */
  otraCuentaSinVinculada: string;
  otraCuenta: (deLaCopia: string, vinculada: string) => string;
}

/** El aviso del editor cuando la cuenta no tiene clave vinculada (el flujo 13, paso 1). */
export interface AccountText {
  titulo: string;
  porque: string;
  ir: string;
}

const es: KeyText = {
  queEs:
    "En esta KB, lo que escribes se firma con tu clave: así se sabe que lo escribiste tú. " +
    "Ábrela con la copia que guardaste al crearla y su frase.",
  etiquetaCopia: "La copia de tu clave",
  elegirCopia: "Elegir el fichero de la copia",
  ningunFichero: "Ningún fichero elegido",
  ayudaCopia:
    "El fichero clave-mae-….json que descargaste al crear la clave (suele estar en Descargas).",
  etiquetaFrase: "Su frase",
  ayudaFrase: "La que elegiste al guardar la copia.",
  obligatorio: "obligatorio",
  faltaCopia: "Elige el fichero de la copia de tu clave.",
  faltaFrase: "Escribe la frase de la copia.",
  fraseNoAbre: "La frase no abre esta copia, o la copia está alterada.",
  noEsCopia:
    "Ese fichero no es la copia de una clave de mae-web. La copia es el fichero clave-mae-….json " +
    "que descargaste al crear la clave; una clave PGP (.asc) u otro fichero no sirven.",
  noSeLee: "No se pudo leer ese fichero. Elige la copia de tu clave otra vez.",
  demasiadoGrande:
    "Ese fichero es demasiado grande para ser la copia de una clave (la copia ocupa unos cientos de bytes).",
  sinRespuesta:
    "No hubo respuesta al abrir la clave. Vuelve a probar; si sigue, recarga la página.",
  abriendo: "Abriendo la clave…",
  sinRecordada:
    "Este navegador ya no tiene la copia recordada: ábrela con su fichero (clave-mae-….json).",
  recordar: "Recordar la copia en este navegador",
  noEsLaVinculada: "Esa copia no es la de la clave vinculada a tu cuenta: no se recuerda.",
  olvidaLaRecordada:
    "Olvida la copia de este navegador («Olvidar la copia en este navegador») y abre la buena desde su fichero.",
  recordadaAqui: "Este navegador recuerda la copia: en el editor, basta con la frase.",
  noSeRecordo: "Este navegador no pudo recordar la copia",
  ayudaRecordar:
    "Así, otro día, basta con la frase. Se guarda la copia cifrada, nunca la frase. Desmárcalo si este ordenador es compartido: la copia queda cifrada con tu frase, pero otra persona de este navegador podría intentar abrirla.",
  abrirConFrase: "Abre tu clave con su frase: este navegador recuerda su copia.",
  usarOtroFichero: "Usar otro fichero",
  olvidarCopia: "Olvidar la copia en este navegador",
  copiaOlvidada: "Este navegador ya no recuerda la copia.",
  sinClave: "¿Aún no tienes clave, o perdiste su copia?",
  prepararla: "Prepárala en «Tu clave de MAE»",
  otraCuentaSinVinculada:
    "Aún no se sabe qué clave tiene vinculada tu cuenta (la conexión no ha empezado): vuelve a probar en un momento.",
  otraCuenta: (deLaCopia, vinculada) =>
    `Esta copia es de la clave ${deLaCopia}; la vinculada a tu cuenta es ${vinculada}. ` +
    "Abre la copia de esa clave. Si la perdiste, quien administra mae-web tiene que desvincularla para que vincules otra.",
};

const en: KeyText = {
  queEs:
    "In this KB, what you write is signed with your key: that is how it is known you wrote it. " +
    "Open it with the copy you saved when you created it, and its passphrase.",
  etiquetaCopia: "Your key's backup copy",
  elegirCopia: "Choose the backup file",
  ningunFichero: "No file chosen",
  ayudaCopia:
    "The clave-mae-….json file you downloaded when you created the key (usually in Downloads).",
  etiquetaFrase: "Its passphrase",
  ayudaFrase: "The one you chose when you saved the copy.",
  obligatorio: "required",
  faltaCopia: "Choose your key's backup file.",
  faltaFrase: "Write the copy's passphrase.",
  fraseNoAbre: "The passphrase doesn't open this copy, or the copy has been altered.",
  noEsCopia:
    "That file isn't the backup of a mae-web key. The backup is the clave-mae-….json file " +
    "you downloaded when you created the key; a PGP key (.asc) or any other file won't do.",
  noSeLee: "That file couldn't be read. Choose your key's backup again.",
  demasiadoGrande: "That file is too big to be a key's backup (the backup is a few hundred bytes).",
  sinRespuesta:
    "There was no answer while opening the key. Try again; if it persists, reload the page.",
  abriendo: "Opening the key…",
  sinRecordada:
    "This browser no longer has the remembered copy: open it with its file (clave-mae-….json).",
  recordar: "Remember the copy in this browser",
  noEsLaVinculada: "That copy isn't the one of the key bound to your account: it isn't remembered.",
  olvidaLaRecordada:
    "Forget this browser's copy (“Forget the copy in this browser”) and open the right one from its file.",
  recordadaAqui: "This browser remembers the copy: in the editor, the passphrase is enough.",
  noSeRecordo: "This browser couldn't remember the copy",
  ayudaRecordar:
    "Then, another day, the passphrase is enough. The encrypted copy is stored, never the passphrase. Untick it if this computer is shared: the copy stays encrypted with your passphrase, but someone else using this browser could try to open it.",
  abrirConFrase: "Open your key with its passphrase: this browser remembers its copy.",
  usarOtroFichero: "Use another file",
  olvidarCopia: "Forget the copy in this browser",
  copiaOlvidada: "This browser no longer remembers the copy.",
  sinClave: "No key yet, or lost its copy?",
  prepararla: "Set it up in “Your MAE key”",
  otraCuentaSinVinculada:
    "It isn't known yet which key your account has bound (the connection hasn't started): try again in a moment.",
  otraCuenta: (deLaCopia, vinculada) =>
    `This copy is of key ${deLaCopia}; the one bound to your account is ${vinculada}. ` +
    "Open that key's copy. If you lost it, whoever administers mae-web has to unbind it so you can bind another.",
};

const cuentaEs: AccountText = {
  titulo: "Termina de preparar tu cuenta",
  porque:
    "Para editar aquí, lo que escribes se firma con tu clave, y tu cuenta aún no tiene ninguna. " +
    "Prepárala en unos minutos (crearla, guardar su copia y vincularla) y vuelve.",
  ir: "Preparar mi clave",
};

const cuentaEn: AccountText = {
  titulo: "Finish setting up your account",
  porque:
    "To edit here, what you write is signed with your key, and your account has none yet. " +
    "Set it up in a few minutes (create it, save its copy and bind it) and come back.",
  ir: "Set up my key",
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
 * Lo que dice la página de la clave (clave-vista.ts) al ir por sus pasos. La página no lee el idioma
 * elegido (no toca ningún almacén del navegador, ADR-0017): sale en el de omisión, como su HTML.
 */
export interface KeyPageText {
  forgotOnLeave: string;
  forgotIdle: (minutes: number) => string;
  forgotSaved: (why: string) => string;
  forgotLost: (why: string) => string;
  discarded: string;
  forgotten: string;
  bindUncertain: (done: string, ifBound: string) => string;
  bound: string;
  bindNeedsSession: string;
  signInToBind: string;
  saveFirst: string;
  generating: string;
  generated: (fingerprint: string) => string;
  binding: string;
  boundDone: string;
  encrypting: string;
  downloaded: (name: string) => string;
  savedBindNext: string;
  savedCanForget: string;
  chooseFile: string;
  openingCopy: string;
  tooBig: string;
  opened: (fingerprint: string) => string;
}

const paginaEs: KeyPageText = {
  forgotOnLeave: "La clave se olvidó al salir de la página",
  forgotIdle: (m) => `La clave se olvidó tras ${String(m)} minutos sin actividad`,
  forgotSaved: (por) => `${por}: ya no está en esta página. Para volver a usarla, abre su copia.`,
  forgotLost: (por) =>
    `${por}, sin copia guardada: se ha perdido. Si estaba vinculada, un administrador tiene que desvincularla.`,
  discarded: "Clave descartada sin copia.",
  forgotten: "Clave olvidada: ya no está en esta página.",
  bindUncertain: (hecho, si) => `${hecho} La vinculación no tuvo respuesta: ${si}.`,
  bound: "Vinculada a tu cuenta.",
  bindNeedsSession: "Vincular necesita la entrada con tu cuenta (la sesión del servidor).",
  signInToBind: "Entra con tu cuenta para vincular.",
  saveFirst:
    "Primero guarda su copia (el paso 2): sin ella, perder la clave vinculada deja tu cuenta sin poder firmar.",
  generating: "Generando la clave…",
  generated: (h) => `Clave generada. Su huella es ${h}. Ahora, guarda su copia.`,
  binding: "Vinculando la clave a tu cuenta…",
  boundDone:
    "Clave vinculada a tu cuenta. Para editar en una KB, su propietario tiene que darte de alta como editora o editor; después, en el editor, abre tu clave con su copia.",
  encrypting: "Cifrando la copia…",
  downloaded: (n) =>
    `Copia descargada: ${n} (en tu carpeta de descargas). Muévela a un sitio seguro y tuyo (ver arriba), comprueba que está y confírmalo.`,
  savedBindNext: "Copia guardada. Ahora, vincula la clave a tu cuenta (el paso 3).",
  savedCanForget: "Copia guardada. Ya puedes olvidar la clave.",
  chooseFile: "Elige el fichero de la copia.",
  openingCopy: "Abriendo la copia…",
  tooBig: "El fichero pasa de 64 KiB: no es una copia de una clave.",
  opened: (h) => `Copia abierta. La huella de la clave es ${h}.`,
};

const paginaEn: KeyPageText = {
  forgotOnLeave: "The key was forgotten when you left the page",
  forgotIdle: (m) => `The key was forgotten after ${String(m)} minutes without activity`,
  forgotSaved: (why) => `${why}: it is no longer on this page. To use it again, open its copy.`,
  forgotLost: (why) =>
    `${why}, with no saved copy: it is lost. If it was bound, an administrator has to unbind it.`,
  discarded: "Key discarded without a copy.",
  forgotten: "Key forgotten: it is no longer on this page.",
  bindUncertain: (done, ifBound) => `${done} Binding got no answer: ${ifBound}.`,
  bound: "Bound to your account.",
  bindNeedsSession: "Binding needs you signed in with your account (the server session).",
  signInToBind: "Sign in with your account to bind it.",
  saveFirst:
    "Save its copy first (step 2): without it, losing the bound key leaves your account unable to sign.",
  generating: "Generating the key…",
  generated: (h) => `Key generated. Its fingerprint is ${h}. Now, save its copy.`,
  binding: "Binding the key to your account…",
  boundDone:
    "Key bound to your account. To edit in a KB, its owner has to add you as an editor; then, in the editor, open your key with its copy.",
  encrypting: "Encrypting the copy…",
  downloaded: (n) =>
    `Copy downloaded: ${n} (in your downloads folder). Move it somewhere safe and yours (see above), check it is there and confirm.`,
  savedBindNext: "Copy saved. Now, bind the key to your account (step 3).",
  savedCanForget: "Copy saved. You can now forget the key.",
  chooseFile: "Choose the backup file.",
  openingCopy: "Opening the copy…",
  tooBig: "The file is over 64 KiB: it isn't a key's backup.",
  opened: (h) => `Copy opened. The key's fingerprint is ${h}.`,
};

export const KEY_PAGE_TEXT: Readonly<Record<Language, KeyPageText>> = {
  es: paginaEs,
  en: paginaEn,
};

export const TEXTOS_PAGINA_CLAVE: KeyPageText = delIdioma(KEY_PAGE_TEXT);

/** El aviso del editor cuando la cuenta no tiene clave vinculada (el flujo 13, paso 1). */
export const TEXTOS_CUENTA: AccountText = delIdioma(ACCOUNT_TEXT);
