// SPDX-License-Identifier: GPL-3.0-or-later
// Mensajes entre la página y el Worker de mae-org.
import type { Composicion, EntradaComposicion } from "./componer";
import type { ElementoFormato } from "./formato";
import type { Decoracion, Resaltado } from "./resaltado";

/** Lo que cambió desde el texto anterior de un documento, en posiciones de ese texto. */
export interface Tocado {
  desde: number;
  hasta: number;
  longitudAntes: number;
}

export type Peticion =
  | { id: number; op: "componer"; entrada: EntradaComposicion }
  | { id: number; op: "resaltar"; texto: string }
  | { id: number; op: "resaltarDocumento"; texto: string; documento: string; tocado: Tocado | null }
  | { id: number; op: "olvidar"; documento: string }
  | { id: number; op: "formato"; texto: string };

export type Respuesta =
  | {
      id: number;
      ok: true;
      resultado: Composicion | Decoracion[] | ElementoFormato[] | Resaltado | null;
    }
  | { id: number; ok: false; error: string };
