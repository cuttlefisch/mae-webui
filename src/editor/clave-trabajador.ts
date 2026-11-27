// SPDX-License-Identifier: GPL-3.0-or-later
// La clave para editar entre las pestañas y el SharedWorker (ADR-0017, enmienda del 2026-11-21): lo que
// se dicen por el mismo puerto que el editor (mensajes «clave/…»), el lado del SharedWorker
// (ControlClave, con el llavero) y el de la pestaña (ClienteClave).
//
// Por el puerto van, hacia el SharedWorker, la copia y la frase (para abrirla) y «olvidar»; hacia las
// pestañas, solo si está abierta, su huella, si el editor firma en esta KB y un error en texto. Nunca la
// clave, ni nada que se pueda firmar: no hay ningún mensaje de «firma estos bytes».
import { mensajeDeError } from "./clave.ts";
import { OtraCuenta, type EstadoLlavero, type Llavero } from "./llavero.ts";
import type { PuertoSesion } from "./sesion.ts";

export type AClave =
  { t: "clave/hola" } | { t: "clave/abrir"; copia: string; frase: string } | { t: "clave/olvidar" };

export type DeClave =
  | {
      t: "clave/estado";
      estado: EstadoLlavero;
      /** Si el editor firma en esta KB (undefined: aún no se sabe; entonces, como si sí). */
      firma: boolean | undefined;
    }
  | { t: "clave/error"; mensaje: string };

/** Lo más que se acepta como copia (una copia de verdad son unos cientos de bytes). */
export const MAX_COPIA = 16 * 1024;

/** El lado del SharedWorker. */
export class ControlClave {
  private readonly llavero: Llavero;
  private readonly principal: () => string | undefined;
  private readonly firma: () => boolean | undefined;
  private readonly puertos = new Set<PuertoSesion>();

  constructor(
    llavero: Llavero,
    principal: () => string | undefined,
    firma: () => boolean | undefined,
  ) {
    this.llavero = llavero;
    this.principal = principal;
    this.firma = firma;
    llavero.alCambiar(() => {
      this.avisarATodas();
    });
  }

  /** A cada pestaña que saludó: el estado (también cuando cambia si el editor firma en la KB). */
  avisarATodas(): void {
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

  private estado(): DeClave {
    return { t: "clave/estado", estado: this.llavero.estado, firma: this.firma() };
  }

  private async atender(p: PuertoSesion, m: AClave): Promise<void> {
    switch (m.t) {
      case "clave/hola":
        this.puertos.add(p);
        this.enviar(p, this.estado());
        return;
      case "clave/olvidar":
        this.llavero.olvidar("pedido");
        return;
      case "clave/abrir": {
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

  /** Abre la clave en el SharedWorker con la copia (su texto) y la frase. */
  abrir(copia: string, frase: string): void {
    this.puerto.postMessage({ t: "clave/abrir", copia, frase } satisfies AClave);
  }

  olvidar(): void {
    this.puerto.postMessage({ t: "clave/olvidar" } satisfies AClave);
  }
}
