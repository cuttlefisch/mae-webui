// SPDX-License-Identifier: GPL-3.0-or-later
// Mensajes entre la página y el Worker de mae-org.
import type { Composicion, EntradaComposicion } from "./componer";
import type { Decoracion } from "./resaltado";

export type Peticion =
  | { id: number; op: "componer"; entrada: EntradaComposicion }
  | { id: number; op: "resaltar"; texto: string };

export type Respuesta =
  | { id: number; ok: true; resultado: Composicion | Decoracion[] }
  | { id: number; ok: false; error: string };
