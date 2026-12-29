// SPDX-License-Identifier: GPL-3.0-or-later
// La clave para editar entre las pestañas y el SharedWorker (ADR-0017, enmiendas del 2026-11-21 y del
// 2026-12-04): lo que se dicen por el mismo puerto que el editor (mensajes «clave/…»), el lado del
// SharedWorker (ControlClave, con el llavero y la clave guardada en este dispositivo) y el de la
// pestaña (ClienteClave).
//
// Por el puerto van, hacia el SharedWorker: la copia y la frase (para abrirla, de otro navegador); la
// clave envuelta que creó la página de la clave (el cifrado, el IV y la clave AES-GCM no extraíble:
// nunca la semilla); borrar la de este dispositivo; y volver a conectar tras vincularla. Hacia las
// pestañas: si está abierta y su huella, las huellas guardadas en este dispositivo para la cuenta de la
// sesión, la vinculada (el principal) si se sabe, si el editor firma en esta KB, y un error en texto; y
// a la página de la clave, la clave envuelta que pide para hacer su copia. Nunca la semilla ni nada que
// se pueda firmar: no hay ningún mensaje de «firma estos bytes».
import { mensajeDeError } from "./clave.ts";
import type { ResultadoReconexion } from "./despacho.ts";
import { type AlmacenClaves, type ClaveEnvuelta, esClaveEnvuelta } from "./clave-dispositivo.ts";
import { TEXTOS_CLAVE } from "./textos-clave.ts";
import { OtraCuenta, type EstadoLlavero, type Llavero } from "./llavero.ts";
import type { PuertoSesion } from "./sesion.ts";

export type AClave =
  | { t: "clave/hola" }
  /** Abrir con la copia y su frase (y guardarla envuelta en este dispositivo). */
  | { t: "clave/abrir"; copia: string; frase: string }
  /** Guardar la clave que la página de la clave envolvió (nunca la semilla). `n`: su respuesta. */
  | { t: "clave/guardar"; n: number; clave: ClaveEnvuelta }
  /** La clave envuelta de `huella`, si es de la cuenta de la sesión (para su copia). */
  | { t: "clave/leer"; n: number; huella: string }
  /** Borrar de este dispositivo la clave de `huella` (de la cuenta de la sesión). */
  | { t: "clave/borrar"; n: number; huella: string }
  /** Se vinculó una clave, o llegó el alta en la KB: que la sesión con el demonio lo intente otra vez. */
  | { t: "clave/reconectar" };

/** Las peticiones con respuesta, sin su número (lo pone ClienteClave). */
type Peticion =
  | { t: "clave/guardar"; clave: ClaveEnvuelta }
  | { t: "clave/leer"; huella: string }
  | { t: "clave/borrar"; huella: string };

export type DeClave =
  | {
      t: "clave/estado";
      estado: EstadoLlavero;
      /** Si el editor firma en esta KB (undefined: aún no se sabe; entonces, como si sí). */
      firma: boolean | undefined;
      /** Las huellas guardadas en este dispositivo para la cuenta de la sesión (sin almacén, nada). */
      dispositivo?: string[];
      /** La huella vinculada a la cuenta (el principal de session/hello), si ya se sabe. */
      vinculada?: string;
    }
  | { t: "clave/error"; mensaje: string }
  /** La respuesta a «guardar», «leer» y «borrar»: bien (con la clave envuelta, a «leer») o su error. */
  | { t: "clave/hecho"; n: number; clave?: ClaveEnvuelta }
  | { t: "clave/fallo"; n: number; mensaje: string }
  /** Cómo salió «reconectar» (Despachador.intentarReconectar): la página de la clave dice si no pudo. */
  | { t: "clave/reconexion"; resultado: ResultadoReconexion };

/** Lo más que se acepta como copia (una copia de verdad son unos cientos de bytes). */
export const MAX_COPIA = 16 * 1024;

/** Lo que se dice a los demás SharedWorker del origen (trabajador-compartido.ts, BroadcastChannel). */
export interface AvisoDispositivo {
  t: "borrada" | "guardada";
  huella: string;
}

/** La clave guardada en este dispositivo (ADR-0017, enmienda del 2026-12-04), por cuenta. */
export interface ClavesDelDispositivo {
  almacen: AlmacenClaves;
  /** La cuenta de la sesión (cuentaDe), o undefined sin sesión. */
  cuenta: () => string | undefined;
  /** Que lo sepan los demás SharedWorker del origen (los de otras KB). */
  avisar?: (m: AvisoDispositivo) => void;
}

/** Un fallo que se dice tal cual a quien lo pidió (nada secreto: lo escribe este fichero). */
class FalloDelDispositivo extends Error {
  override readonly name = "FalloDelDispositivo";
}

/** El lado del SharedWorker. */
export class ControlClave {
  private readonly llavero: Llavero;
  private readonly principal: () => string | undefined;
  private readonly firma: () => boolean | undefined;
  private readonly claves: ClavesDelDispositivo | undefined;
  private readonly reconectar: () => ResultadoReconexion;
  private readonly puertos = new Set<PuertoSesion>();
  /** Las huellas de este dispositivo para la cuenta de ahora (lo último que se leyó del almacén). */
  private enDispositivo: string[] = [];
  /** La huella vinculada que se dijo a las pestañas la última vez (estado). */
  private dicha: string | undefined;
  /** El principal del último session/hello (alPrincipal), aunque la sesión lo negara después. */
  private delHello: string | undefined;

  constructor(
    llavero: Llavero,
    principal: () => string | undefined,
    firma: () => boolean | undefined,
    claves?: ClavesDelDispositivo,
    reconectar: () => ResultadoReconexion = () => "no",
  ) {
    this.llavero = llavero;
    this.principal = principal;
    this.firma = firma;
    this.claves = claves;
    this.reconectar = reconectar;
    llavero.alCambiar(() => {
      this.avisarATodas();
    });
  }

  /** A cada pestaña que saludó: el estado (también cuando cambia si el editor firma en la KB). */
  avisarATodas(): void {
    for (const p of this.puertos) this.enviar(p, this.estado());
    void this.refrescarDispositivo();
  }

  /**
   * Otro SharedWorker del mismo origen guardó o borró una clave de este dispositivo: el llavero lo sabe
   * (una borrada que estaba abierta se olvida) y las pestañas también.
   */
  deOtro(m: AvisoDispositivo): void {
    if (m.t === "borrada") this.llavero.borrada(m.huella);
    else this.llavero.refrescar();
    void this.refrescarDispositivo();
  }

  /** Lee del almacén las huellas de la cuenta de ahora; si cambiaron, lo dice a las pestañas. */
  private async refrescarDispositivo(): Promise<void> {
    const cuenta = this.claves?.cuenta();
    let huellas: string[] = [];
    if (this.claves !== undefined && cuenta !== undefined) {
      try {
        huellas = (await this.claves.almacen.deLaCuenta(cuenta)).sort();
      } catch (e) {
        console.error("no se pudo leer la clave de este dispositivo:", e);
      }
    }
    if (huellas.join("\n") === this.enDispositivo.join("\n")) return;
    this.enDispositivo = huellas;
    for (const p of this.puertos) this.enviar(p, this.estado());
  }

  conectar(p: PuertoSesion): void {
    p.addEventListener("message", (e) => {
      const m = e.data as { t?: unknown } | null;
      if (typeof m?.t !== "string") return;
      if (m.t === "adios") {
        this.puertos.delete(p);
        return;
      }
      if (!m.t.startsWith("clave/")) return;
      void this.atender(p, m as AClave);
    });
  }

  /**
   * La sesión con el demonio dijo su principal (session/hello) o terminó: si la huella vinculada ya no
   * es la que se dijo a las pestañas, se lo dice a todas. Con la clave sin abrir nada más cambia, y una
   * pestaña seguiría con la de antes: el «tú» del historial (vista-historial.ts) sería de otro.
   */
  siCambiaPrincipal(): void {
    if (this.vinculada() === this.dicha) return;
    this.avisarATodas();
  }

  /**
   * Lo que dijo session/hello, antes de que el proveedor lo guarde o lo niegue: si la misma conexión
   * vuelve con otra identidad, el proveedor termina sin guardarla, y su huella sigue siendo la de antes.
   */
  principalDelHello(h: string): void {
    this.delHello = h;
  }

  /**
   * La huella que se dice a las pestañas: la de la sesión, solo si el último hello dijo la misma. Si
   * dijo otra, la sesión se está sustituyendo, y no se dice ninguna (el «tú» de nadie).
   */
  private vinculada(): string | undefined {
    const p = this.principal();
    if (p === undefined || p === "") return undefined;
    return this.delHello === undefined || this.delHello === p ? p : undefined;
  }

  private estado(): DeClave {
    const vinculada = this.vinculada();
    this.dicha = vinculada;
    return {
      t: "clave/estado",
      estado: this.llavero.estado,
      firma: this.firma(),
      ...(this.claves === undefined ? {} : { dispositivo: [...this.enDispositivo] }),
      ...(vinculada === undefined ? {} : { vinculada }),
    };
  }

  /**
   * Guarda la clave que envolvió la página de la clave, para la cuenta de la sesión. Solo con su
   * forma (la clave AES-GCM no extraíble, el IV y el cifrado de su tamaño) y, si se sabe la huella
   * vinculada, solo la de esa clave: otra página del mismo origen no puede poner la de otra.
   */
  private async guardar(c: unknown): Promise<void> {
    const cuenta = this.claves?.cuenta();
    if (this.claves === undefined || cuenta === undefined)
      throw new FalloDelDispositivo(TEXTOS_CLAVE.sinAlmacen);
    if (!esClaveEnvuelta(c)) throw new FalloDelDispositivo(TEXTOS_CLAVE.noEsClaveEnvuelta);
    const vinculada = this.principal();
    if (vinculada !== undefined && vinculada !== "" && c.huella !== vinculada)
      throw new FalloDelDispositivo(TEXTOS_CLAVE.noEsLaVinculada);
    // La de esa huella, si ya está y es de otra cuenta, no se pisa (como leer y borrar: solo lo de la
    // cuenta de la sesión). Si no, otra cuenta del mismo perfil del navegador la borraría.
    const antes = await this.claves.almacen.leer(c.huella);
    if (antes !== undefined && antes.cuenta !== cuenta)
      throw new FalloDelDispositivo(TEXTOS_CLAVE.deOtraCuenta);
    await this.claves.almacen.guardar({ ...c, cuenta });
    this.llavero.refrescar();
    this.claves.avisar?.({ t: "guardada", huella: c.huella });
    await this.refrescarDispositivo();
  }

  /** La clave envuelta de `huella`, solo si es de la cuenta de la sesión. */
  private async leer(huella: unknown): Promise<ClaveEnvuelta> {
    const cuenta = this.claves?.cuenta();
    if (this.claves === undefined || cuenta === undefined || typeof huella !== "string")
      throw new FalloDelDispositivo(TEXTOS_CLAVE.sinClaveAqui);
    const r = await this.claves.almacen.leer(huella);
    if (r?.cuenta !== cuenta) throw new FalloDelDispositivo(TEXTOS_CLAVE.sinClaveAqui);
    return { v: r.v, huella: r.huella, iv: r.iv, cifrado: r.cifrado, envoltura: r.envoltura };
  }

  /** Borra la clave de `huella`, solo si es de la cuenta de la sesión; abierta, se olvida. */
  private async borrar(huella: unknown): Promise<void> {
    const cuenta = this.claves?.cuenta();
    if (this.claves === undefined || cuenta === undefined || typeof huella !== "string")
      throw new FalloDelDispositivo(TEXTOS_CLAVE.sinClaveAqui);
    const r = await this.claves.almacen.leer(huella);
    if (r?.cuenta !== cuenta) throw new FalloDelDispositivo(TEXTOS_CLAVE.sinClaveAqui);
    await this.claves.almacen.borrar(huella);
    this.llavero.borrada(huella);
    this.claves.avisar?.({ t: "borrada", huella });
    await this.refrescarDispositivo();
  }

  private async atender(p: PuertoSesion, m: AClave): Promise<void> {
    switch (m.t) {
      case "clave/hola":
        this.puertos.add(p);
        this.enviar(p, this.estado());
        await this.refrescarDispositivo();
        return;
      case "clave/reconectar": {
        this.llavero.refrescar();
        const resultado = this.reconectar();
        this.enviar(p, { t: "clave/reconexion", resultado });
        this.avisarATodas();
        return;
      }
      case "clave/guardar":
      case "clave/leer":
      case "clave/borrar": {
        const n = typeof m.n === "number" && Number.isSafeInteger(m.n) ? m.n : -1;
        try {
          if (m.t === "clave/guardar") {
            await this.guardar(m.clave);
            this.enviar(p, { t: "clave/hecho", n });
          } else if (m.t === "clave/leer") {
            this.enviar(p, { t: "clave/hecho", n, clave: await this.leer(m.huella) });
          } else {
            await this.borrar(m.huella);
            this.enviar(p, { t: "clave/hecho", n });
          }
        } catch (e) {
          const mensaje = e instanceof FalloDelDispositivo ? e.message : mensajeDeError(e);
          this.enviar(p, { t: "clave/fallo", n, mensaje });
        }
        return;
      }
      case "clave/abrir": {
        const cuentaAlPedir = this.claves?.cuenta();
        // La copia y la frase solo viven en esta llamada: no se guardan en ninguna parte (un texto de
        // JavaScript no se puede borrar; se suelta al acabar).
        const copia = typeof m.copia === "string" ? m.copia : "";
        const frase = typeof m.frase === "string" ? m.frase : "";
        if (copia === "" || copia.length > MAX_COPIA || frase === "") {
          this.enviar(p, { t: "clave/error", mensaje: TEXTOS_CLAVE.faltaCopiaOFrase });
          return;
        }
        let guardada: boolean;
        try {
          ({ guardada } = await this.llavero.abrir(copia, frase, this.principal, cuentaAlPedir));
        } catch (e) {
          const mensaje = e instanceof OtraCuenta ? e.message : mensajeDeError(e);
          this.enviar(p, { t: "clave/error", mensaje });
          return;
        }
        const h = this.llavero.estado;
        if (guardada && h.abierta) this.claves?.avisar?.({ t: "guardada", huella: h.huella });
        // Abierta, pero no se pudo guardar en este dispositivo: se edita igual, y se dice.
        if (!guardada && this.claves !== undefined)
          this.enviar(p, { t: "clave/error", mensaje: TEXTOS_CLAVE.noSeGuardo });
        await this.refrescarDispositivo();
        return;
      }
    }
  }

  private enviar(p: PuertoSesion, m: DeClave): void {
    try {
      p.postMessage(m);
    } catch (e) {
      console.error("no se pudo mandar a una pestaña:", e);
    }
  }
}

/** Lo más que una pestaña espera la respuesta del SharedWorker a guardar, leer o borrar. */
export const PLAZO_DISPOSITIVO_MS = 30_000;

/** El lado de la pestaña. */
export class ClienteClave {
  private readonly puerto: PuertoSesion;
  estado: Extract<DeClave, { t: "clave/estado" }> | undefined;
  alEstado: (e: Extract<DeClave, { t: "clave/estado" }>) => void = () => undefined;
  alError: (mensaje: string) => void = () => undefined;
  /** Cómo salió la última petición de reconectar (Despachador.intentarReconectar). */
  alReconexion: (resultado: ResultadoReconexion) => void = () => undefined;
  private n = 0;
  private readonly esperando = new Map<
    number,
    { ok: (c: ClaveEnvuelta | undefined) => void; mal: (e: Error) => void }
  >();
  private readonly plazoMs: number;

  constructor(puerto: PuertoSesion, op: { plazoMs?: number } = {}) {
    this.puerto = puerto;
    this.plazoMs = op.plazoMs ?? PLAZO_DISPOSITIVO_MS;
    puerto.addEventListener("message", (e) => {
      const m = e.data as DeClave | null;
      if (m?.t === "clave/estado") {
        this.estado = m;
        this.alEstado(m);
      } else if (m?.t === "clave/error") {
        this.alError(m.mensaje);
      } else if (m?.t === "clave/reconexion") {
        this.alReconexion(m.resultado);
      } else if (m?.t === "clave/hecho" || m?.t === "clave/fallo") {
        const w = this.esperando.get(m.n);
        this.esperando.delete(m.n);
        if (m.t === "clave/hecho") w?.ok(m.clave);
        else w?.mal(new Error(m.mensaje));
      }
    });
    puerto.postMessage({ t: "clave/hola" } satisfies AClave);
  }

  /** Una petición con respuesta, que acaba siempre: con ella, con su fallo o al pasar el plazo. */
  private pedir(m: Peticion): Promise<ClaveEnvuelta | undefined> {
    const n = ++this.n;
    return new Promise((ok, mal) => {
      const reloj = setTimeout(() => {
        this.esperando.delete(n);
        mal(new Error(TEXTOS_CLAVE.sinRespuesta));
      }, this.plazoMs);
      this.esperando.set(n, {
        ok: (c) => {
          clearTimeout(reloj);
          ok(c);
        },
        mal: (e) => {
          clearTimeout(reloj);
          mal(e);
        },
      });
      this.puerto.postMessage({ ...m, n } satisfies AClave);
    });
  }

  /** El SharedWorker cayó: lo que se le pidió y no contestó, rechazado. */
  caido(): void {
    for (const [n, w] of [...this.esperando]) {
      this.esperando.delete(n);
      w.mal(new Error(TEXTOS_CLAVE.sinRespuesta));
    }
  }

  /** Abre la clave en el SharedWorker con la copia (su texto) y la frase. */
  abrir(copia: string, frase: string): void {
    this.puerto.postMessage({ t: "clave/abrir", copia, frase } satisfies AClave);
  }

  /** Guarda en este dispositivo la clave envuelta (clave-dispositivo.ts, envolver). */
  async guardar(clave: ClaveEnvuelta): Promise<void> {
    await this.pedir({ t: "clave/guardar", clave });
  }

  /** La clave envuelta de `huella` guardada en este dispositivo (de la cuenta de la sesión). */
  async leer(huella: string): Promise<ClaveEnvuelta> {
    const c = await this.pedir({ t: "clave/leer", huella });
    if (c === undefined) throw new Error(TEXTOS_CLAVE.sinClaveAqui);
    return c;
  }

  /** Borra de este dispositivo la clave de `huella`. */
  async borrar(huella: string): Promise<void> {
    await this.pedir({ t: "clave/borrar", huella });
  }

  /** Que la sesión con el demonio lo intente otra vez (tras vincular, o al llegar el alta). */
  reconectar(): void {
    this.puerto.postMessage({ t: "clave/reconectar" } satisfies AClave);
  }
}
