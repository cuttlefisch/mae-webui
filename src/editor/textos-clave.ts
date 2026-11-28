// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que dice el editor de la clave para firmar (clave-barra.ts, el desplegable de la cabecera; y los
// errores de abrirla, del SharedWorker: clave-trabajador.ts, llavero.ts). En un sitio: lo usan la
// interfaz y las pruebas de los flujos (ADR-0021), y es lo que se traduce.

/** La huella, corta: lo que se reconoce de ella a simple vista. */
export const huellaCorta = (huella: string): string =>
  huella.length > 15 ? `${huella.slice(0, 15)}…` : huella;

export const TEXTOS_CLAVE = {
  /** Para qué es, en el desplegable con la clave cerrada. */
  queEs:
    "En esta KB, lo que escribes se firma con tu clave: así se sabe que lo escribiste tú. " +
    "Ábrela con la copia que guardaste al crearla y su frase.",
  etiquetaCopia: "La copia de tu clave",
  /** El botón que abre el selector de ficheros (file-picker.ts), y lo que dice sin ninguno. */
  elegirCopia: "Elegir el fichero de la copia",
  ningunFichero: "Ningún fichero elegido",
  ayudaCopia:
    "El fichero clave-mae-….json que descargaste al crear la clave (suele estar en Descargas).",
  etiquetaFrase: "Su frase",
  ayudaFrase: "La que elegiste al guardar la copia.",
  obligatorio: "obligatorio",
  faltaCopia: "Elige el fichero de la copia de tu clave.",
  faltaFrase: "Escribe la frase de la copia.",
  /** mae-crypto «open»: la frase no es, o la copia está alterada (no se distingue). */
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
} as const;

/**
 * La copia abre una clave que no es la vinculada a tu cuenta. Con las dos huellas (cortas), y qué hacer.
 * Empieza siempre igual (MENSAJE_OTRA_CUENTA, llavero.ts).
 */
export function textoOtraCuenta(base: string, deLaCopia: string, vinculada?: string): string {
  const cual =
    vinculada === undefined
      ? "Aún no se sabe qué clave tiene vinculada tu cuenta (la conexión no ha empezado): vuelve a probar en un momento."
      : `Esta copia es de la clave ${huellaCorta(deLaCopia)}; la vinculada a tu cuenta es ${huellaCorta(vinculada)}. ` +
        "Abre la copia de esa clave. Si la perdiste, quien administra mae-web tiene que desvincularla para que vincules otra.";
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

/** El aviso del editor cuando la cuenta no tiene clave vinculada (el flujo 13, paso 1). */
export const TEXTOS_CUENTA = {
  titulo: "Termina de preparar tu cuenta",
  porque:
    "Para editar aquí, lo que escribes se firma con tu clave, y tu cuenta aún no tiene ninguna. " +
    "Prepárala en unos minutos (crearla, guardar su copia y vincularla) y vuelve.",
  ir: "Preparar mi clave",
} as const;
