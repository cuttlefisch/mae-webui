// SPDX-License-Identifier: GPL-3.0-or-later
// La página de la clave (clave.html; ADR-0017, enmienda del 2026-12-04): pinta lo que dicen
// ClaveEnMemoria (clave.ts) y el SharedWorker, y lleva cada cosa que se hace en ella:
//
// - Crear la clave, en un solo clic («Create my key»): generarla, guardarla envuelta en este
//   dispositivo, vincularla a la cuenta (la prueba de posesión), pedir a la sesión que vuelva a
//   conectar y, en cuanto hay acceso a la KB, volver a donde se estaba. Mientras el alta no llega
//   (el alta la da la sincronización de los grupos), se reintenta cada ESPERA_ACCESO_MS durante los
//   minutos que dice el servidor (MAE_WEB_ESPERA_ALTA_MIN, por /_/yo; sin ellos, INTENTOS_ACCESO veces),
//   y con «Check again» cuando se quiera; después, a quién escribir (MAE_WEB_CONTACTO_ACCESO).
// - La copia (opcional), olvidar la clave de este navegador (con un aviso que hay que confirmar),
//   abrir una copia (se guarda en este navegador) y el estado.
//
// La clave está en la memoria de la página solo mientras dura cada paso: al acabarlo, bien o mal, se
// olvida (forget y dispose). Todo con textContent: nada se lee como marcado. Lo que pasa se dice en
// una región viva (role=status) y los errores en otra (role=alert); el foco va a lo siguiente. Las
// frases se borran de sus campos en cuanto se usan, salgan bien o mal.
import {
  type ClaveEnMemoria,
  type Copia,
  FalloDeClave,
  INACTIVIDAD_MS,
  mensajeDeError,
  type Olvido,
  problemaDeFrase,
  type Vinculador,
  vigilarSalidas,
  type VistaDeClave,
} from "./clave.ts";
import type { ClaveEnvuelta } from "./clave-dispositivo.ts";
import type { Alta } from "./oidc.ts";
import { mountFilePicker } from "./file-picker.ts";
import { huellaCorta, TEXTOS_CLAVE, TEXTOS_PAGINA_CLAVE as P } from "./textos-clave.ts";
import { AUTO_LOCK, shouldAutoCreate, type AutoKeyState } from "./auto-key.ts";
import {
  isAccountConflict,
  type Replacer,
  type ReplaceState,
  shouldAskCurrent,
  shouldOfferReplace,
  stepUpKind,
} from "./replace-key.ts";
import { appendStepUpLink } from "./step-up.ts";

/** La clave de este dispositivo, por el SharedWorker (ClienteClave de clave-trabajador.ts). */
export interface DispositivoDeLaPagina {
  guardar(c: ClaveEnvuelta): Promise<void>;
  leer(huella: string): Promise<ClaveEnvuelta>;
  borrar(huella: string): Promise<void>;
  /** Que la sesión con el demonio lo intente otra vez (Despachador.reconectar). */
  reconectar(): void;
}

export interface OpcionesVista {
  /** La sesión del SharedWorker para vincular; sin ella (con los tokens de desarrollo), no se puede. */
  vinculador?: Vinculador;
  /** La clave de este dispositivo (el SharedWorker); sin ella, no se puede crear ni guardar. */
  dispositivo?: DispositivoDeLaPagina;
  /** Sustituir la clave de la cuenta (replace-key.ts); sin ella, no se ofrece. */
  sustituidor?: Replacer;
  /** La KB de la página: la del acceso que se espera. */
  kb?: string;
  /** Volver a donde se estaba, con la clave creada y el acceso a la KB. */
  volver?: () => void;
  /**
   * Crearla sola, sin el botón, si la cuenta no tiene clave vinculada (auto-key.ts; ADR-0017,
   * enmienda del 2026-12-14). Llega con «auto=1» desde la KB; la página comprueba por su cuenta si
   * puede (autoKeyAllowed, la misma regla que la KB), una vez, antes de crearla: esto.
   */
  auto?: () => Promise<boolean>;
  /** El cerrojo entre pestañas (Web Locks); sin él, no se crea sola. Las pruebas ponen el suyo. */
  cerrojo?: LockManager | undefined;
  /** Cómo se descarga la copia (las pruebas pueden poner lo suyo). */
  descargar?: (c: Copia) => void;
  /** Cada cuánto se vuelve a mirar si hay acceso (ESPERA_ACCESO_MS), y cuántas veces. */
  esperaMs?: number;
  intentos?: number;
}

/** Lo que se sabe de la cuenta: del SharedWorker (la clave) y de su conexión con el demonio. */
export interface EstadoDeLaCuenta {
  /** Las huellas guardadas en este dispositivo para la cuenta; undefined, aún no se sabe. */
  huellas?: string[] | undefined;
  /** La vinculada a la cuenta (el principal de session/hello), si se sabe. */
  vinculada?: string | undefined;
  /**
   * La conexión con el demonio para esta KB: «sin-vincular» (identity_not_bound), «dentro» (unida a
   * la KB: tiene acceso), «sustituida» (la clave de la sesión se revocó: /ws 4410), o undefined
   * (conectando, esperando el alta, sin conexión…).
   */
  acceso?: "sin-vincular" | "dentro" | "sustituida" | undefined;
}

export interface Vista {
  /** Si hay sesión (la barra de la sesión lo dice): sin ella no se crea ni se vincula. */
  sesion(dentro: boolean): void;
  /** Lo nuevo que se sabe de la cuenta (lo que no se da, se queda como estaba). */
  cuenta(e: EstadoDeLaCuenta): void;
  /** Lo que el servidor dice de la espera del alta (/_/yo): cuánto esperar y a quién escribir. */
  alta(a: Alta): void;
  /**
   * Cómo salió una petición de conectar otra vez (Despachador.intentarReconectar): con algo abierto en
   * otra pestaña no se reconecta, y mientras se espera se dice por qué (si no, «Comprobando…» sin más).
   */
  reconexion(resultado: "si" | "no" | "algo-abierto"): void;
}

/** Cada cuánto se vuelve a mirar si llegó el alta en la KB (el propietario, o una sincronización). */
export const ESPERA_ACCESO_MS = 10_000;
/**
 * Cuántas veces, sola, si el servidor no dice cuánto esperar (cinco minutos); después, con «Check
 * again».
 */
export const INTENTOS_ACCESO = 30;

/**
 * Cuántas veces mirar, cada `esperaMs`, para cubrir `esperaMin` minutos (los del servidor): las que
 * hagan falta para llegar al final, no una menos. Sin `esperaMin`, `porOmision`.
 */
export function intentosDeAlta(
  esperaMin: number | undefined,
  esperaMs: number,
  porOmision: number,
): number {
  return esperaMin === undefined ? porOmision : Math.ceil((esperaMin * 60_000) / esperaMs);
}

/**
 * Cuánto vive el enlace (blob:) de una copia descargada. Revocarlo en seguida puede cancelar la
 * descarga en algunos navegadores (empiezan a leerlo después del clic); un minuto es de sobra para que
 * empiece. Y al salir de la página, todos.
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

/** Lo que se dice cuando la clave se olvidó sola a medio paso (al salir, o sin actividad). */
export function avisoDeOlvido(o: Olvido): string {
  const por = o.motivo === "salida" ? P.forgotOnLeave : P.forgotIdle(INACTIVIDAD_MS / 60_000);
  return P.forgotStep(por);
}

function el(raiz: ParentNode, id: string): HTMLElement {
  const e = raiz.querySelector(`#${id}`);
  if (!(e instanceof HTMLElement)) throw new Error(`falta #${id}`);
  return e;
}

/** El foco a un encabezado, con él arriba de la ventana. */
function irA(raiz: ParentNode, id: string): void {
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

type Fase = "cargando" | "sin-clave" | "en-otro" | "lista" | "esperando";

export function montarClave(
  raiz: ParentNode,
  clave: ClaveEnMemoria,
  op: OpcionesVista = {},
): Vista {
  const main = el(raiz, "clave");
  const estado = el(raiz, "clave-estado");
  const error = el(raiz, "clave-error");
  const otra = el(raiz, "clave-otra");
  const secSustituir = el(raiz, "clave-sustituir");
  const sustituir = boton(raiz, "clave-sustituir-boton");
  const sustituirConfirmar = el(raiz, "clave-sustituir-confirmar");
  const sustituirSi = boton(raiz, "clave-sustituir-si");
  const sustituirNo = boton(raiz, "clave-sustituir-no");
  const secCrear = el(raiz, "clave-crear");
  const crear = boton(raiz, "clave-crear-boton");
  const crearPorque = el(raiz, "clave-crear-porque");
  const secEsperando = el(raiz, "clave-esperando");
  const esperandoTexto = el(raiz, "clave-esperando-texto");
  const comprobar = boton(raiz, "clave-comprobar");
  const secAqui = el(raiz, "clave-aqui");
  const huella = el(raiz, "clave-huella");
  const vinculacion = el(raiz, "clave-vinculacion");
  const secCopia = el(raiz, "clave-copia");
  const frase = entrada(raiz, "clave-frase");
  const fraseOtra = entrada(raiz, "clave-frase-otra");
  const descargar = boton(raiz, "clave-descargar");
  const secOlvidar = el(raiz, "clave-olvidar-seccion");
  const olvidar = boton(raiz, "clave-olvidar");
  const confirmar = el(raiz, "clave-olvidar-confirmar");
  const olvidarSi = boton(raiz, "clave-olvidar-si");
  const olvidarNo = boton(raiz, "clave-olvidar-no");
  const secAbrir = el(raiz, "clave-abrir-seccion");
  const fichero = entrada(raiz, "clave-fichero");
  // El botón en el idioma de la página en lugar del control nativo (file-picker.ts).
  const elegirFichero = mountFilePicker(fichero, {
    choose: TEXTOS_CLAVE.elegirCopia,
    none: TEXTOS_CLAVE.ningunFichero,
  });
  const fraseAbrir = entrada(raiz, "clave-frase-abrir");
  const abrir = boton(raiz, "clave-abrir");
  const bajar = op.descargar ?? descargarFichero;
  const disp = op.dispositivo;
  const esperaMs = op.esperaMs ?? ESPERA_ACCESO_MS;
  const intentosPorOmision = op.intentos ?? INTENTOS_ACCESO;
  let maxIntentos = intentosPorOmision;
  let alta: Alta = {};

  let dentro = false;
  let ocupada = false;
  /** Sube al olvidar: la acción que estaba en curso ya no pinta nada. */
  let vez = 0;
  const cuenta: EstadoDeLaCuenta = { huellas: disp === undefined ? [] : undefined };
  /** Se creó la clave en esta visita y se espera el acceso a la KB para volver. */
  let esperando = false;
  /** Ya se intentó crearla sola en esta visita (una vez, nunca más). */
  let autoEmpezada = false;
  let intentos = 0;
  let reloj: ReturnType<typeof setTimeout> | undefined;
  /** La clave que se olvidó sola (una salida) en medio del paso de ahora: si su vinculación quedó incierta. */
  let olvidadaEnElPaso: VistaDeClave | undefined;
  // Leída por una función: la cambia una salida (vigilarSalidas) en medio del paso, cosa que el
  // análisis de flujo de TypeScript no ve.
  const olvidadaIncierta = () => olvidadaEnElPaso?.vinculacionIncierta === true;
  /** Vincular dijo que la cuenta ya tiene otra clave (binding_conflict, subject). */
  let conflicto = false;
  /** La clave de la cuenta según el demonio (GET /identity/binding), y si ya se preguntó. */
  let actual: string | undefined;
  let preguntada = false;
  /** En esta sustitución, la de antes ya se quitó (y la nueva aún no está): se dice al fallar. */
  let quitadaYa = false;

  const decir = (texto: string) => {
    error.textContent = "";
    estado.textContent = texto;
  };
  const fallar = (e: unknown) => {
    estado.textContent = "";
    if (isAccountConflict(e)) conflicto = true;
    const paso = stepUpKind(e);
    if (paso === undefined) {
      error.textContent = mensajeDeError(e);
      return;
    }
    // Una entrada vieja, o sin segundo factor: confirmar, y de vuelta a esta página. Si la de antes
    // ya se quitó, se dice: al volver, la página ofrece crear la nueva.
    error.textContent = quitadaYa ? P.confirmAfterRemoved : P.confirmFirst;
    appendStepUpLink(error, paso, P.confirmIdentity);
  };

  /** La clave de la cuenta en este dispositivo: la vinculada si se sabe; si no, la que haya. */
  const mia = (): string | undefined => {
    const huellas = cuenta.huellas ?? [];
    if (cuenta.acceso === "sin-vincular") return undefined;
    if (cuenta.vinculada !== undefined)
      return huellas.includes(cuenta.vinculada) ? cuenta.vinculada : undefined;
    return huellas[0];
  };

  const fase = (): Fase => {
    if (esperando) return "esperando";
    if (cuenta.huellas === undefined) return "cargando";
    if (mia() !== undefined) return "lista";
    if (cuenta.vinculada !== undefined && cuenta.acceso !== "sin-vincular") return "en-otro";
    return "sin-clave";
  };

  const estadoSustituir = (): ReplaceState => ({
    phase: fase(),
    conflict: conflicto,
    current: actual,
    asked: preguntada,
    able:
      dentro && op.sustituidor !== undefined && op.vinculador !== undefined && disp !== undefined,
  });

  /** Pregunta al demonio cuál es la clave de la cuenta, si hace falta (una vez; sin ocupar la página). */
  const preguntarActualSiToca = () => {
    const s = op.sustituidor;
    if (s === undefined || !shouldAskCurrent(estadoSustituir())) return;
    preguntada = true;
    s.miVinculacion().then(
      (h) => {
        actual = h;
        pintar();
      },
      // Un demonio sin la ruta (de una versión anterior de MAE), o sin vinculación: no se ofrece sustituirla.
      () => undefined,
    );
  };

  const pintar = () => {
    const f = fase();
    main.dataset["fase"] = f;
    const ofrecer = shouldOfferReplace(estadoSustituir());
    secSustituir.hidden = !ofrecer;
    sustituir.disabled = ocupada;
    sustituirSi.disabled = ocupada;
    if (!ofrecer) sustituirConfirmar.hidden = true;
    const h = mia();
    secCrear.hidden = f !== "sin-clave";
    const sinVincular =
      op.vinculador === undefined || disp === undefined ? P.bindNeedsSession : undefined;
    crear.disabled = ocupada || !dentro || sinVincular !== undefined;
    crearPorque.textContent = sinVincular ?? (dentro ? "" : P.signInToBind);
    otra.hidden = f !== "en-otro";
    otra.textContent =
      f === "en-otro" && cuenta.vinculada !== undefined
        ? (ofrecer ? P.boundElsewhereReplace : P.boundElsewhere)(huellaCorta(cuenta.vinculada))
        : "";
    secEsperando.hidden = f !== "esperando";
    esperandoTexto.textContent = P.waiting(op.kb ?? "", alta.esperaMin);
    comprobar.disabled = ocupada;
    // Mientras se espera el acceso, también: la huella (con ella da el alta el propietario) y la copia.
    const conClave = f === "lista" || (f === "esperando" && h !== undefined);
    secAqui.hidden = !conClave;
    secCopia.hidden = !conClave;
    secOlvidar.hidden = f !== "lista";
    huella.textContent = h ?? "";
    vinculacion.textContent = h !== undefined && h === cuenta.vinculada ? P.bound : "";
    frase.disabled = ocupada;
    fraseOtra.disabled = ocupada;
    descargar.disabled = ocupada || disp === undefined;
    olvidar.disabled = ocupada || disp === undefined;
    olvidarSi.disabled = ocupada;
    secAbrir.hidden = f === "cargando" || f === "esperando";
    fichero.disabled = ocupada;
    fraseAbrir.disabled = ocupada;
    abrir.disabled = ocupada || disp === undefined;
    preguntarActualSiToca();
    crearSolaSiToca();
  };

  /**
   * Una acción a la vez: los controles, desactivados mientras dura. El foco va adonde diga la acción
   * al acabar, cuando ya están activos (un control desactivado no lo toma). Al acabar, bien o mal, la
   * clave no se queda en la página.
   */
  const accion = async (f: (vigente: () => boolean) => Promise<string | undefined>) => {
    if (ocupada) return;
    const esta = ++vez;
    const vigente = () => esta === vez;
    ocupada = true;
    error.textContent = "";
    pintar();
    let destino: string | undefined;
    try {
      destino = await f(vigente);
    } catch (e) {
      if (vigente()) fallar(e);
    } finally {
      clave.olvidarYa();
      if (vigente()) {
        ocupada = false;
        pintar();
      }
    }
    if (destino !== undefined && vigente()) irA(raiz, destino);
  };

  /** Lo en curso, cancelado (la clave se olvidó sola): ya no pinta nada, y los controles, activos. */
  const soltar = () => {
    vez++;
    ocupada = false;
    pintar();
  };

  /** Vuelve a intentar la sesión cada esperaMs, hasta maxIntentos; después, con «Check again». */
  const programarIntento = () => {
    clearTimeout(reloj);
    reloj = undefined;
    if (!esperando) return;
    if (intentos >= maxIntentos) {
      decir(P.waitingStopped(alta.esperaMin, alta.contacto));
      return;
    }
    reloj = setTimeout(() => {
      intentos++;
      disp?.reconectar();
      programarIntento();
    }, esperaMs);
  };

  const llegoElAcceso = () => {
    if (!esperando) return;
    esperando = false;
    clearTimeout(reloj);
    reloj = undefined;
    decir(P.goingBack);
    pintar();
    op.volver?.();
  };

  const esperarAcceso = () => {
    esperando = true;
    intentos = 0;
    pintar();
    disp?.reconectar();
    programarIntento();
    // Si ya hay acceso (la sesión volvió antes de esto), en seguida.
    if (cuenta.acceso === "dentro") llegoElAcceso();
  };

  /** La clave sola (auto-key.ts): una vez, con el cerrojo entre pestañas, como el botón. */
  const estadoAuto = (): AutoKeyState => ({
    requested: op.auto !== undefined,
    started: false,
    phase: fase(),
    access: cuenta.acceso,
    deviceKeys: cuenta.huellas?.length,
    canCreate: !crear.disabled,
  });
  // Cómo acabó «crearla sola» (data-auto, para quien mira la página desde fuera: las pruebas). Solo
  // con «auto=1», y una vez: «no» (no tocaba, o la página no lo permitió), «otra-pestana» (otra la
  // estaba creando), «intentada» (la intentó crear y vincular: cómo salió lo dicen la fase y la
  // huella, no esto) o «error». Sin él, aún no ha acabado.
  const acabarAuto = (como: "no" | "otra-pestana" | "intentada" | "error") => {
    if (op.auto !== undefined && main.dataset["auto"] === undefined) main.dataset["auto"] = como;
  };
  const crearSolaSiToca = () => {
    if (!shouldAutoCreate({ ...estadoAuto(), started: autoEmpezada })) {
      // Sin haber empezado, con la clave ya aquí (lista o esperando el alta) o la cuenta vinculada a
      // la de otro navegador: no toca. («sin-clave» no: el botón puede estar parado un momento.)
      const f = fase();
      if (!autoEmpezada && (f === "lista" || f === "esperando" || f === "en-otro"))
        acabarAuto("no");
      return;
    }
    autoEmpezada = true;
    const permitida = op.auto;
    const cerrojo = op.cerrojo;
    // Sin Web Locks no se sabe si otra pestaña la está creando: el botón, como siempre.
    if (permitida === undefined || cerrojo === undefined) {
      acabarAuto("no");
      return;
    }
    void (async () => {
      // La página lo comprueba por su cuenta (un enlace puede traer «auto=1»): si no, el botón.
      if (!(await permitida())) {
        acabarAuto("no");
        return;
      }
      await cerrojo.request(AUTO_LOCK, { ifAvailable: true }, async (l) => {
        // Otra pestaña la está creando: esta no crea otra (la sesión dirá cuando esté).
        if (l === null) {
          acabarAuto("otra-pestana");
          return;
        }
        // Otra vez, ya con el cerrojo: otra pestaña pudo crearla y guardarla mientras tanto.
        if (!shouldAutoCreate(estadoAuto())) {
          acabarAuto("no");
          return;
        }
        await crearYVincular(P.autoCreating);
        acabarAuto("intentada");
      });
    })().catch((e: unknown) => {
      acabarAuto("error");
      console.error("la clave sola:", e instanceof Error ? e.name : typeof e);
    });
  };

  /** Crea una clave, la guarda aquí y la vincula; dentro de una acción (crearYVincular, sustituir). */
  const crearYVincularPaso = async (primero: string): Promise<string | undefined> => {
    const v = op.vinculador;
    if (v === undefined || disp === undefined) return undefined;
    olvidadaEnElPaso = undefined;
    decir(primero);
    const nueva = await clave.generar("mae-web");
    // Guardada antes de vincularla: una clave vinculada siempre está en algún sitio.
    await clave.guardarEnDispositivo((c) => disp.guardar(c));
    decir(P.binding);
    try {
      await clave.vincular(v);
    } catch (e) {
      // Sin vincular con certeza (una negativa, o sin llegar a presentarla): fuera de este
      // dispositivo, que no sirve. Si pudo vincularse (sin respuesta; también si la clave se olvidó
      // sola con la prueba ya presentada), se queda: sería la buena.
      const incierta = clave.vista?.vinculacionIncierta === true || olvidadaIncierta();
      if (!incierta) {
        await disp.borrar(nueva.huella).catch((err: unknown) => {
          console.error(
            "no se pudo borrar la clave sin vincular:",
            err instanceof Error ? err.name : typeof err,
          );
        });
      } else {
        // Si se vinculó, la sesión con el demonio entra ahora (y lo dice: la vinculada).
        disp.reconectar();
      }
      throw e;
    }
    clave.olvidarYa();
    // Vinculada: es la de la cuenta (la sesión lo dirá también al volver a conectar).
    cuenta.vinculada = nueva.huella;
    cuenta.huellas = [...new Set([...(cuenta.huellas ?? []), nueva.huella])].sort();
    cuenta.acceso = undefined;
    conflicto = false;
    decir(P.created(nueva.huella));
    esperarAcceso();
    return "h-esperando";
  };

  const crearYVincular = (primero: string) => accion(() => crearYVincularPaso(primero));

  sustituir.addEventListener("click", () => {
    sustituirConfirmar.hidden = false;
    sustituirNo.focus();
  });
  sustituirNo.addEventListener("click", () => {
    sustituirConfirmar.hidden = true;
    sustituir.focus();
  });
  const sustituirYa = () =>
    accion(async () => {
      const s = op.sustituidor;
      const vieja = actual;
      if (s === undefined || vieja === undefined) return undefined;
      quitadaYa = false;
      decir(P.replacing);
      // MAE la quita y la revoca (deja de valer en todas partes); después, la nueva, como siempre.
      await s.desvincular(vieja);
      quitadaYa = true;
      actual = undefined;
      conflicto = false;
      cuenta.vinculada = undefined;
      cuenta.acceso = "sin-vincular";
      const destino = await crearYVincularPaso(P.creating);
      quitadaYa = false;
      return destino;
    });

  sustituirSi.addEventListener("click", () => {
    sustituirConfirmar.hidden = true;
    const cerrojo = op.cerrojo;
    // Con el cerrojo de la clave sola: otra pestaña no crea una a la vez (auto-key.ts). Si otra lo
    // tiene, está creando la de la cuenta: esta no sustituye nada.
    if (cerrojo === undefined) {
      void sustituirYa();
      return;
    }
    void cerrojo
      .request(AUTO_LOCK, { ifAvailable: true }, async (l) => {
        if (l === null) {
          error.textContent = P.otherTabCreating;
          return;
        }
        await sustituirYa();
      })
      .catch((e: unknown) => {
        fallar(e);
      });
  });

  crear.addEventListener("click", () => {
    void crearYVincular(P.creating);
  });

  comprobar.addEventListener("click", () => {
    if (!esperando) return;
    decir(P.checking);
    intentos = 0;
    disp?.reconectar();
    programarIntento();
  });

  descargar.addEventListener("click", () => {
    void accion(async () => {
      const f = frase.value;
      const otraFrase = fraseOtra.value;
      frase.value = "";
      fraseOtra.value = "";
      const h = mia();
      if (disp === undefined || h === undefined) return undefined;
      // La frase se mira antes de abrir nada.
      const problema = problemaDeFrase(f, otraFrase);
      if (problema !== undefined) throw new FalloDeClave(problema);
      decir(P.encrypting);
      await clave.abrirDeDispositivo(await disp.leer(h), h);
      const copia = await clave.guardar(f, otraFrase);
      clave.olvidarYa();
      bajar(copia);
      decir(P.downloaded(copia.nombre));
      return undefined;
    });
  });

  olvidar.addEventListener("click", () => {
    confirmar.hidden = false;
    olvidarNo.focus();
  });
  olvidarNo.addEventListener("click", () => {
    confirmar.hidden = true;
    olvidar.focus();
  });
  olvidarSi.addEventListener("click", () => {
    confirmar.hidden = true;
    void accion(async () => {
      const h = mia();
      if (disp === undefined || h === undefined) return undefined;
      await disp.borrar(h);
      // Hasta que el SharedWorker lo diga, ya no está.
      cuenta.huellas = (cuenta.huellas ?? []).filter((x) => x !== h);
      decir(P.forgottenHere);
      return undefined;
    });
  });

  abrir.addEventListener("click", () => {
    void accion(async (vigente) => {
      const f = fraseAbrir.value;
      fraseAbrir.value = "";
      const archivo = fichero.files?.[0];
      if (disp === undefined) return undefined;
      if (archivo === undefined) {
        error.textContent = P.chooseFile;
        return undefined;
      }
      // Una copia es pequeña (unos cientos de bytes): una más grande no se lee.
      if (archivo.size > 64 * 1024) {
        error.textContent = P.tooBig;
        estado.textContent = "";
        return undefined;
      }
      decir(P.openingCopy);
      const texto = await archivo.text();
      // Si la clave se olvidó mientras se leía (una salida), no se abre.
      if (!vigente()) return undefined;
      const v = await clave.abrir(texto, f);
      await clave.guardarEnDispositivo((c) => disp.guardar(c));
      clave.olvidarYa();
      fichero.value = "";
      elegirFichero.refresh();
      cuenta.huellas = [...new Set([...(cuenta.huellas ?? []), v.huella])].sort();
      // La sesión, otra vez: si estaba parada por esta clave, ahora la tiene.
      disp.reconectar();
      decir(P.opened(v.huella));
      return "h-aqui";
    });
  });

  vigilarSalidas(clave, {
    ventana: globalThis,
    documento: document,
    olvidada(o) {
      olvidadaEnElPaso = o.vista;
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
    cuenta(e) {
      if ("huellas" in e) cuenta.huellas = e.huellas;
      if ("vinculada" in e) cuenta.vinculada = e.vinculada;
      if ("acceso" in e) cuenta.acceso = e.acceso;
      if (cuenta.acceso === "dentro") llegoElAcceso();
      else if (esperando && "acceso" in e && e.acceso === "sustituida") {
        // La clave de la sesión se revocó mientras se esperaba: se dice, y se mira en seguida si
        // la cuenta tiene otra (con otra vinculada, se entra; sin ninguna, «sin-vincular», abajo).
        decir(P.keyReplacedChecking);
        disp?.reconectar();
      } else if (esperando && "acceso" in e && e.acceso === "sin-vincular") {
        // La cuenta ya no tiene clave vinculada (se sustituyó o se quitó): no se espera más un alta que
        // no puede llegar; se dice, y la página ofrece crear otra o abrir la que se tenga.
        esperando = false;
        clearTimeout(reloj);
        reloj = undefined;
        cuenta.vinculada = undefined;
        decir(P.keyNoLongerBound);
      }
      pintar();
    },
    reconexion(resultado) {
      if (resultado === "algo-abierto" && esperando) decir(P.otherTabOpen);
    },
    alta(a) {
      alta = a;
      maxIntentos = intentosDeAlta(a.esperaMin, esperaMs, intentosPorOmision);
      // Una espera más larga que la que ya acabó: se sigue mirando (sin reloj en marcha, no hay otro).
      if (esperando && reloj === undefined && intentos < maxIntentos) programarIntento();
      pintar();
    },
  };
}
