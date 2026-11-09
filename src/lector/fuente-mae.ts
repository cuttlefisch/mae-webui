// SPDX-License-Identifier: GPL-3.0-or-later
// La fuente del almacén de lectura sobre una conexión con el demonio: =kb/query.list= y
// =kb/query.get= (MAE 0.14.139, #869). Lo que llega se comprueba antes de usarlo: el almacén no se
// fía de que un campo tenga el tipo que debería.
import type { ConexionDemonio } from "../demonio/conexion.ts";
import { listarPagina } from "../demonio/lista-kb.ts";
import type { FuenteKb, NodoTraido, PaginaLista } from "./almacen.ts";

function objeto(v: unknown, que: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new Error(`${que}: no es un objeto`);
  return v as Record<string, unknown>;
}

export class FuenteMae implements FuenteKb {
  private readonly conexion: Pick<ConexionDemonio, "pedir">;
  private readonly kb: string;

  constructor(conexion: Pick<ConexionDemonio, "pedir">, kb: string) {
    this.conexion = conexion;
    this.kb = kb;
  }

  listar(after: string | undefined): Promise<PaginaLista> {
    // La misma comprobación que el índice del editor (lo que significan unavailable y title).
    return listarPagina((m, p) => this.conexion.pedir(m, p), this.kb, after);
  }

  async traer(id: string): Promise<NodoTraido> {
    const r = objeto(
      await this.conexion.pedir("kb/query.get", { kb_id: this.kb, node_id: id }),
      "kb/query.get",
    );
    if (typeof r["version"] !== "string" || typeof r["body"] !== "string") {
      throw new Error(`kb/query.get: ${id} sin versión o sin cuerpo`);
    }
    // Si no dice si está truncado, no se da por entero: no se publicaría algo cortado.
    if (typeof r["body_truncated"] !== "boolean") {
      throw new Error(`kb/query.get: ${id} sin body_truncated`);
    }
    return { version: r["version"], body: r["body"], body_truncated: r["body_truncated"] };
  }
}
