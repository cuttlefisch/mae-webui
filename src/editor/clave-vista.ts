// SPDX-License-Identifier: GPL-3.0-or-later
// La página de la clave (clave.html; ADR-0017): pinta lo que dice ClaveEnMemoria (clave.ts) y lleva
// cada paso: generar, vincular, guardar la copia, olvidar, y abrir una copia. Todo con textContent:
// nada se lee como marcado. Lo que pasa se dice en una región viva (role=status) y los errores en
// otra (role=alert); el foco va al paso siguiente.
//
// Las frases se borran de sus campos en cuanto se usan, salgan bien o mal.
//
// Olvidar (y descartar) se puede siempre, también con algo en curso: lo cancela. Y la clave se olvida
// sola al salir de la página y tras INACTIVIDAD_MS sin actividad (vigilarSalidas), y se dice.
import {
  type ClaveEnMemoria,
  type Copia,
  INACTIVIDAD_MS,
  mensajeDeError,
  type Olvido,
  SI_SE_VINCULO,
  type Vinculador,
  vigilarSalidas,
  type VistaDeClave,
} from "./clave.ts";
import { mountFilePicker } from "./file-picker.ts";
import { TEXTOS_CLAVE } from "./textos-clave.ts";

export interface OpcionesVista {
  /** La sesión del SharedWorker para vincular; sin ella (con los tokens de desarrollo), no se puede. */
  vinculador?: Vinculador;
  /** Cómo se descarga la copia (las pruebas pueden poner lo suyo). */
  descargar?: (c: Copia) => void;
  /**
   * Recordar la copia en este navegador (el SharedWorker: ADR-0017, enmienda del 2026-11-28). Sin
   * esto (los tokens de desarrollo), la casilla no está.
   */
  recordar?: (copia: string) => void;
}

export interface Vista {
  /** Si hay sesión (la barra de la sesión lo dice): sin ella no se vincula. */
  sesion(dentro: boolean): void;
}

/**
 * Cuánto vive el enlace (blob:) de una copia descargada. Revocarlo en seguida puede cancelar la
 * descarga en algunos navegadores (empiezan a leerlo después del clic), y quien la usa confirmaría una
 * copia que no está; un minuto es de sobra para que empiece. Y al salir de la página, todos.
 */
export const VIDA_ENLACE_COPIA_MS = 60_000;

const enlaces = new Set<string>();
let revocarAlSalir = false;

function revocar(url: string): void {
  if (enlaces.delete(url)) URL.revokeObjectURL(url);
}

/** La descarga de verdad: un enlace a un Blob, pulsado y quitado; el Blob, revocado más tarde. */
export function descargarFichero(c: Copia): void {
  const url = URL.createObjectURL(new Blob([c.texto], { type: "application/json" }));
  enlaces.add(url);
  const a = document.createElement("a");
  a.href = url;
  a.download = c.nombre;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    revocar(url);
  }, VIDA_ENLACE_COPIA_MS);
  if (!revocarAlSalir) {
    revocarAlSalir = true;
    addEventListener("pagehide", () => {
      for (const u of [...enlaces]) revocar(u);
    });
  }
}

/** Lo que se dice cuando la clave se olvidó sola. */
export function avisoDeOlvido(o: Olvido): string {
  const por =
    o.motivo === "salida"
      ? "La clave se olvidó al salir de la página"
      : `La clave se olvidó tras ${String(INACTIVIDAD_MS / 60_000)} minutos sin actividad`;
  return o.vista?.guardada === true
    ? `${por}: ya no está en esta página. Para volver a usarla, abre su copia.`
    : `${por}, sin copia guardada: se ha perdido. Si estaba vinculada, un administrador tiene que desvincularla.`;
}

/**
 * Lo que se dice cuando quien la usa olvida o descarta la clave: y, si se canceló una vinculación que
 * se presentó sin respuesta (vinculacionIncierta), que pudo hacerse.
 */
export function avisoAlOlvidar(v: VistaDeClave | undefined, sinCopia: boolean): string {
  const hecho = sinCopia
    ? "Clave descartada sin copia."
    : "Clave olvidada: ya no está en esta página.";
  return v?.vinculacionIncierta === true
    ? `${hecho} La vinculación no tuvo respuesta: ${SI_SE_VINCULO}.`
    : hecho;
}

function el(raiz: ParentNode, id: string): HTMLElement {
  const e = raiz.querySelector(`#${id}`);
  if (!(e instanceof HTMLElement)) throw new Error(`falta #${id}`);
  return e;
}

/**
 * El foco al encabezado del paso siguiente, con el paso arriba de la ventana: con el desplazamiento
 * que hace el navegador al dar el foco, el encabezado queda justo en el borde de abajo, y lo que la
 * página escribe después encima (que este navegador recuerda la copia) lo saca de la vista (el flujo 13,
 * a 1920 px).
 */
function irAlPaso(raiz: ParentNode, id: string): void {
  const h = el(raiz, id);
  h.focus({ preventScroll: true });
  h.scrollIntoView({ block: "start" });
}

function entrada(raiz: ParentNode, id: string): HTMLInputElement {
  const e = el(raiz, id);
  if (!(e instanceof HTMLInputElement)) throw new Error(`#${id} no es un campo`);
  return e;
}

function boton(raiz: ParentNode, id: string): HTMLButtonElement {
  const e = el(raiz, id);
  if (!(e instanceof HTMLButtonElement)) throw new Error(`#${id} no es un botón`);
  return e;
}

export function montarClave(
  raiz: ParentNode,
  clave: ClaveEnMemoria,
  op: OpcionesVista = {},
): Vista {
  const main = el(raiz, "clave");
  const estado = el(raiz, "clave-estado");
  const error = el(raiz, "clave-error");
  const etiqueta = entrada(raiz, "clave-etiqueta");
  const generar = boton(raiz, "clave-generar");
  const datos = el(raiz, "clave-datos");
  const huella = el(raiz, "clave-huella");
  const publica = el(raiz, "clave-publica");
  const vincular = boton(raiz, "clave-vincular");
  const vinculacion = el(raiz, "clave-vinculacion");
  const frase = entrada(raiz, "clave-frase");
  const fraseOtra = entrada(raiz, "clave-frase-otra");
  const descargar = boton(raiz, "clave-descargar");
  const guardada = entrada(raiz, "clave-guardada");
  const recordarAqui = raiz.querySelector("#clave-recordar-pagina");
  if (op.recordar === undefined && recordarAqui instanceof HTMLElement) {
    recordarAqui.parentElement?.setAttribute("hidden", "");
    raiz.querySelector("#clave-recordar-pagina-ayuda")?.setAttribute("hidden", "");
  }
  /** La última copia descargada, hasta que se confirma (para recordarla) o se olvida la clave. */
  let ultimaCopia: string | undefined;
  const olvidar = boton(raiz, "clave-olvidar");
  const descartar = boton(raiz, "clave-descartar");
  const fichero = entrada(raiz, "clave-fichero");
  // El botón en español en lugar del control nativo (file-picker.ts).
  const elegirFichero = mountFilePicker(fichero, {
    choose: TEXTOS_CLAVE.elegirCopia,
    none: TEXTOS_CLAVE.ningunFichero,
  });
  const fraseAbrir = entrada(raiz, "clave-frase-abrir");
  const abrir = boton(raiz, "clave-abrir");
  const bajar = op.descargar ?? descargarFichero;

  let dentro = false;
  let ocupada = false;
  /** Sube al olvidar: la acción que estaba en curso ya no pinta nada. */
  let vez = 0;

  const decir = (texto: string) => {
    error.textContent = "";
    estado.textContent = texto;
  };
  const fallar = (e: unknown) => {
    estado.textContent = "";
    error.textContent = mensajeDeError(e);
  };

  const pintar = () => {
    const v: VistaDeClave | undefined = clave.vista;
    main.dataset["fase"] =
      v === undefined
        ? "sin-clave"
        : v.guardada
          ? "guardada"
          : v.vinculada !== undefined
            ? "vinculada"
            : "con-clave";
    datos.hidden = v === undefined;
    huella.textContent = v?.huella ?? "";
    publica.textContent = v?.publica ?? "";
    etiqueta.disabled = ocupada || v !== undefined;
    generar.disabled = ocupada || v !== undefined;
    // Se vincula después de guardar la copia, nunca antes: una clave vinculada sin copia que se pierde
    // (al cerrar la página, a los diez minutos) deja la cuenta sin poder firmar hasta que un
    // administrador la desvincule (lo que pasó el 25/11).
    const conCopia = v !== undefined && (v.guardada || v.origen === "abierta");
    vincular.disabled =
      ocupada ||
      v === undefined ||
      !conCopia ||
      v.vinculada !== undefined ||
      !dentro ||
      !op.vinculador;
    vinculacion.textContent =
      v?.vinculada !== undefined
        ? "Vinculada a tu cuenta."
        : op.vinculador === undefined
          ? "Vincular necesita la entrada con tu cuenta (la sesión del servidor)."
          : !dentro
            ? "Entra con tu cuenta para vincular."
            : v !== undefined && !conCopia
              ? "Primero guarda su copia (el paso 2): sin ella, perder la clave vinculada deja tu cuenta sin poder firmar."
              : "";
    frase.disabled = ocupada || v === undefined;
    fraseOtra.disabled = ocupada || v === undefined;
    descargar.disabled = ocupada || v === undefined;
    guardada.disabled = ocupada || v === undefined || !v.copiaHecha || v.origen === "abierta";
    guardada.checked = v?.guardada ?? false;
    // Olvidar y descartar, también con algo en curso: lo cancelan.
    olvidar.disabled = v === undefined || !v.guardada;
    descartar.hidden =
      v === undefined || v.origen !== "generada" || v.guardada || v.vinculada !== undefined;
    fichero.disabled = ocupada || v !== undefined;
    fraseAbrir.disabled = ocupada || v !== undefined;
    abrir.disabled = ocupada || v !== undefined;
  };

  /**
   * Una acción a la vez: los controles, desactivados mientras dura. El foco va adonde diga la acción
   * al acabar, cuando ya están activos (un control desactivado no lo toma).
   */
  const accion = async (f: (vigente: () => boolean) => Promise<string | undefined>) => {
    if (ocupada) return;
    const mia = ++vez;
    const vigente = () => mia === vez;
    ocupada = true;
    error.textContent = "";
    pintar();
    let destino: string | undefined;
    try {
      destino = await f(vigente);
    } catch (e) {
      if (vigente()) fallar(e);
    } finally {
      if (vigente()) {
        ocupada = false;
        pintar();
      }
    }
    if (destino !== undefined && vigente()) irAlPaso(raiz, destino);
  };

  /** Lo en curso, cancelado (la clave se olvidó): ya no pinta nada, y los controles, activos. */
  const soltar = () => {
    vez++;
    ocupada = false;
    pintar();
  };

  /** Olvidar o descartar, cuando lo pide quien la usa: sin esperar a lo que esté en curso. */
  const olvidarAhora = (sinCopia: boolean) => {
    ultimaCopia = undefined;
    let olvidada: VistaDeClave | undefined;
    try {
      olvidada = clave.olvidar({ sinCopia });
    } catch (e) {
      fallar(e);
      pintar();
      return;
    }
    soltar();
    decir(avisoAlOlvidar(olvidada, sinCopia));
    irAlPaso(raiz, "h-generar");
  };

  generar.addEventListener("click", () => {
    void accion(async () => {
      decir("Generando la clave…");
      const v = await clave.generar(etiqueta.value.trim());
      decir(`Clave generada. Su huella es ${v.huella}. Ahora, guarda su copia.`);
      return "h-copia";
    });
  });

  vincular.addEventListener("click", () => {
    void accion(async () => {
      const v = op.vinculador;
      if (v === undefined) return undefined;
      decir("Vinculando la clave a tu cuenta…");
      await clave.vincular(v);
      decir(
        `Clave vinculada a tu cuenta. Para editar en una KB, su propietario tiene que darte de alta como editora o editor; después, en el editor, abre tu clave con su copia.`,
      );
      return "h-listo";
    });
  });

  descargar.addEventListener("click", () => {
    void accion(async () => {
      const f = frase.value;
      const otra = fraseOtra.value;
      frase.value = "";
      fraseOtra.value = "";
      decir("Cifrando la copia…");
      const copia = await clave.guardar(f, otra);
      bajar(copia);
      ultimaCopia = copia.texto;
      decir(
        `Copia descargada: ${copia.nombre} (en tu carpeta de descargas). Muévela a un sitio seguro y tuyo (ver arriba), comprueba que está y confírmalo.`,
      );
      return "clave-guardada";
    });
  });

  guardada.addEventListener("change", () => {
    if (!guardada.checked) {
      pintar();
      return;
    }
    try {
      clave.confirmarGuardada();
      if (
        op.recordar !== undefined &&
        ultimaCopia !== undefined &&
        recordarAqui instanceof HTMLInputElement &&
        recordarAqui.checked
      )
        op.recordar(ultimaCopia);
      ultimaCopia = undefined;
      decir(
        op.vinculador !== undefined && dentro && clave.vista?.vinculada === undefined
          ? "Copia guardada. Ahora, vincula la clave a tu cuenta (el paso 3)."
          : "Copia guardada. Ya puedes olvidar la clave.",
      );
    } catch (e) {
      fallar(e);
    }
    pintar();
    if (op.vinculador !== undefined && dentro && clave.vista?.vinculada === undefined)
      irAlPaso(raiz, "h-vincular");
  });

  olvidar.addEventListener("click", () => {
    olvidarAhora(false);
  });

  descartar.addEventListener("click", () => {
    olvidarAhora(true);
  });

  abrir.addEventListener("click", () => {
    void accion(async (vigente) => {
      const f = fraseAbrir.value;
      fraseAbrir.value = "";
      const archivo = fichero.files?.[0];
      if (archivo === undefined) {
        error.textContent = "Elige el fichero de la copia.";
        return undefined;
      }
      decir("Abriendo la copia…");
      // Una copia es pequeña (unos cientos de bytes): una más grande no se lee.
      if (archivo.size > 64 * 1024) {
        error.textContent = "El fichero pasa de 64 KiB: no es una copia de una clave.";
        estado.textContent = "";
        return undefined;
      }
      const texto = await archivo.text();
      // Si la clave se olvidó mientras se leía (una salida), no se abre.
      if (!vigente()) return undefined;
      const v = await clave.abrir(texto, f);
      fichero.value = "";
      elegirFichero.refresh();
      decir(`Copia abierta. La huella de la clave es ${v.huella}.`);
      return "h-olvidar";
    });
  });

  vigilarSalidas(clave, {
    ventana: globalThis,
    documento: document,
    olvidada(o) {
      soltar();
      if (o.vista !== undefined) {
        error.textContent = "";
        estado.textContent = avisoDeOlvido(o);
      }
    },
  });

  pintar();
  return {
    sesion(d) {
      dentro = d;
      pintar();
    },
  };
}
