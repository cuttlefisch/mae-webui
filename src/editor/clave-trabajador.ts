// SPDX-License-Identifier: GPL-3.0-or-later
// La clave para editar entre las pestañas y el SharedWorker (ADR-0017, enmienda del 2026-11-21): lo que
// se dicen por el mismo puerto que el editor (mensajes «clave/…»), el lado del SharedWorker
// (ControlClave, con el llavero) y el de la pestaña (ClienteClave).
//
// Por el puerto van, hacia el SharedWorker, la copia y la frase (para abrirla) y «olvidar»; hacia las
// pestañas, solo si está abierta, su huella, si el editor firma en esta KB y un error en texto. Nunca la
// clave, ni nada que se pueda firmar: no hay ningún mensaje de «firma estos bytes».
import { mensajeDeError } from "./clave.ts";
import type { AlmacenCopias } from "./copias-dispositivo.ts";
import { pareceCopia, TEXTOS_CLAVE } from "./textos-clave.ts";
import { OtraCuenta, type EstadoLlavero, type Llavero } from "./llavero.ts";
import type { PuertoSesion } from "./sesion.ts";

export type AClave =
  | { t: "clave/hola" }
  /** `recordar`: si abre, la copia se recuerda en este dispositivo (copias-dispositivo.ts). */
  | { t: "clave/abrir"; copia: string; frase: string; recordar?: boolean }
  /** Con la copia recordada en este dispositivo para la cuenta de la sesión. */
  | { t: "clave/abrir-recordada"; frase: string }
  /** Recordar una copia sin abrirla (la página de la clave, al confirmar que se guardó). */
  | { t: "clave/recordar"; copia: string }
  | { t: "clave/olvidar-copia" }
  | { t: "clave/olvidar" };

export type DeClave =
  | {
      t: "clave/estado";
      estado: EstadoLlavero;
      /** Si el editor firma en esta KB (undefined: aún no se sabe; entonces, como si sí). */
      firma: boolean | undefined;
      /** Si hay una copia recordada en este dispositivo para la cuenta de la sesión. */
      recordada?: boolean;
    }
  | { t: "clave/error"; mensaje: string };

/** Lo más que se acepta como copia (una copia de verdad son unos cientos de bytes). */
export const MAX_COPIA = 16 * 1024;

/** La huella de la cabecera de una copia (el sobre v1), o undefined si no parece una copia. */
function huellaDeCopia(copia: string): string | undefined {
  if (copia.length > MAX_COPIA || !pareceCopia(copia)) return undefined;
  const h = (JSON.parse(copia) as { fingerprint: unknown }).fingerprint;
  return typeof h === "string" ? h : undefined;
}

/** La copia recordada en este dispositivo (ADR-0017, enmienda del 2026-11-28), si la hay. */
export interface CopiasDelDispositivo {
  almacen: AlmacenCopias;
  /** La cuenta de la sesión (cuentaDe), o undefined sin sesión. */
  cuenta: () => string | undefined;
}

/** El lado del SharedWorker. */
export class ControlClave {
  private readonly llavero: Llavero;
  private readonly principal: () => string | undefined;
  private readonly firma: () => boolean | undefined;
  private readonly copias: CopiasDelDispositivo | undefined;
  private readonly puertos = new Set<PuertoSesion>();
  /** Si la cuenta de ahora tiene copia recordada (lo último que se leyó del almacén). */
  private recordada = false;

  constructor(
    llavero: Llavero,
    principal: () => string | undefined,
    firma: () => boolean | undefined,
    copias?: CopiasDelDispositivo,
  ) {
    this.llavero = llavero;
    this.principal = principal;
    this.firma = firma;
    this.copias = copias;
    llavero.alCambiar(() => {
      this.avisarATodas();
    });
  }

  /** A cada pestaña que saludó: el estado (también cuando cambia si el editor firma en la KB). */
  avisarATodas(): void {
    for (const p of this.puertos) this.enviar(p, this.estado());
    void this.refrescarRecordada();
  }

  /** Lee del almacén si la cuenta de ahora tiene copia; si cambió, lo dice a las pestañas. */
  private async refrescarRecordada(): Promise<void> {
    const cuenta = this.copias?.cuenta();
    let hay = false;
    if (this.copias !== undefined && cuenta !== undefined) {
      try {
        hay = (await this.copias.almacen.leer(cuenta)) !== undefined;
      } catch (e) {
        console.error("no se pudo leer la copia recordada:", e);
      }
    }
    if (hay === this.recordada) return;
    this.recordada = hay;
    for (const p of this.puertos) this.enviar(p, this.estado());
  }

  /**
   * Recuerda `copia` para `cuenta` (la de la sesión cuando se pidió: si cambia mientras, no se guarda
   * bajo la nueva). Solo un sobre que lo parece y, si se sabe la huella vinculada, solo el de esa clave:
   * otra página del mismo origen no puede cambiar la copia recordada por la de otra clave.
   */
  private async recordar(copia: string, cuenta = this.copias?.cuenta()): Promise<void> {
    const huella = huellaDeCopia(copia);
    if (this.copias === undefined || cuenta === undefined || huella === undefined) return;
    if (cuenta !== this.copias.cuenta()) return;
    const vinculada = this.principal();
    if (vinculada !== undefined && vinculada !== "" && huella !== vinculada)
      throw new Error(TEXTOS_CLAVE.noEsLaVinculada);
    await this.copias.almacen.guardar(cuenta, { huella, copia });
    await this.refrescarRecordada();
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

  private estado(): DeClave {
    return {
      t: "clave/estado",
      estado: this.llavero.estado,
      firma: this.firma(),
      ...(this.copias === undefined ? {} : { recordada: this.recordada }),
    };
  }

  private async atender(p: PuertoSesion, m: AClave): Promise<void> {
    switch (m.t) {
      case "clave/hola":
        this.puertos.add(p);
        this.enviar(p, this.estado());
        await this.refrescarRecordada();
        return;
      case "clave/olvidar-copia": {
        const cuenta = this.copias?.cuenta();
        if (this.copias !== undefined && cuenta !== undefined) {
          try {
            await this.copias.almacen.olvidar(cuenta);
          } catch (e) {
            this.enviar(p, { t: "clave/error", mensaje: mensajeDeError(e) });
          }
        }
        await this.refrescarRecordada();
        return;
      }
      case "clave/recordar": {
        const copia = typeof m.copia === "string" ? m.copia : "";
        try {
          await this.recordar(copia);
        } catch (e) {
          const mensaje =
            e instanceof Error && e.message === TEXTOS_CLAVE.noEsLaVinculada
              ? e.message
              : mensajeDeError(e);
          this.enviar(p, { t: "clave/error", mensaje });
        }
        return;
      }
      case "clave/abrir-recordada": {
        const frase = typeof m.frase === "string" ? m.frase : "";
        const cuenta = this.copias?.cuenta();
        const r =
          this.copias !== undefined && cuenta !== undefined
            ? await this.copias.almacen.leer(cuenta).catch(() => undefined)
            : undefined;
        if (r === undefined || frase === "") {
          this.enviar(p, {
            t: "clave/error",
            mensaje: r === undefined ? TEXTOS_CLAVE.sinRecordada : TEXTOS_CLAVE.faltaFrase,
          });
          await this.refrescarRecordada();
          return;
        }
        try {
          await this.llavero.abrir(r.copia, frase, this.principal);
        } catch (e) {
          // La recordada es de otra clave (se vinculó otra después): que se olvide y se abra la buena.
          const mensaje =
            e instanceof OtraCuenta
              ? `${e.message} ${TEXTOS_CLAVE.olvidaLaRecordada}`
              : mensajeDeError(e);
          this.enviar(p, { t: "clave/error", mensaje });
        }
        return;
      }
      case "clave/olvidar":
        this.llavero.olvidar("pedido");
        return;
      case "clave/abrir": {
        const cuentaAlPedir = this.copias?.cuenta();
        // La copia y la frase solo viven en esta llamada: no se guardan en ninguna parte (un texto de
        // JavaScript no se puede borrar; se suelta al acabar).
        const copia = typeof m.copia === "string" ? m.copia : "";
        const frase = typeof m.frase === "string" ? m.frase : "";
        if (copia === "" || copia.length > MAX_COPIA || frase === "") {
          this.enviar(p, { t: "clave/error", mensaje: "Falta la copia de la clave o su frase." });
          return;
        }
        try {
          await this.llavero.abrir(copia, frase, this.principal);
        } catch (e) {
          const mensaje = e instanceof OtraCuenta ? e.message : mensajeDeError(e);
          this.enviar(p, { t: "clave/error", mensaje });
          return;
        }
        // Abrió (es la de la cuenta): se recuerda si se pidió. Que no se pueda no impide editar.
        if (m.recordar === true) {
          try {
            await this.recordar(copia, cuentaAlPedir);
          } catch (e) {
            console.error("no se pudo recordar la copia:", e);
          }
        }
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

/** El lado de la pestaña. */
export class ClienteClave {
  private readonly puerto: PuertoSesion;
  estado: Extract<DeClave, { t: "clave/estado" }> | undefined;
  alEstado: (e: Extract<DeClave, { t: "clave/estado" }>) => void = () => undefined;
  alError: (mensaje: string) => void = () => undefined;

  constructor(puerto: PuertoSesion) {
    this.puerto = puerto;
    puerto.addEventListener("message", (e) => {
      const m = e.data as DeClave | null;
      if (m?.t === "clave/estado") {
        this.estado = m;
        this.alEstado(m);
      } else if (m?.t === "clave/error") {
        this.alError(m.mensaje);
      }
    });
    puerto.postMessage({ t: "clave/hola" } satisfies AClave);
  }

  /** Abre la clave en el SharedWorker con la copia (su texto) y la frase; `recordar`, ver AClave. */
  abrir(copia: string, frase: string, recordar = false): void {
    this.puerto.postMessage({ t: "clave/abrir", copia, frase, recordar } satisfies AClave);
  }

  /** Abre la clave con la copia recordada en este dispositivo. */
  abrirRecordada(frase: string): void {
    this.puerto.postMessage({ t: "clave/abrir-recordada", frase } satisfies AClave);
  }

  /** Recuerda una copia en este dispositivo (sin abrirla). */
  recordar(copia: string): void {
    this.puerto.postMessage({ t: "clave/recordar", copia } satisfies AClave);
  }

  /** Olvida la copia recordada en este dispositivo. */
  olvidarCopia(): void {
    this.puerto.postMessage({ t: "clave/olvidar-copia" } satisfies AClave);
  }

  olvidar(): void {
    this.puerto.postMessage({ t: "clave/olvidar" } satisfies AClave);
  }
}
