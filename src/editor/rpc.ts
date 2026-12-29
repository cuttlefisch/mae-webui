// SPDX-License-Identifier: GPL-3.0-or-later
// El sobre JSON-RPC 2.0 del cliente: cómo se arma una petición, cómo se lee una respuesta ya
// analizada y cuál es el tipo (error.data.kind) de una negativa. Puro: ni transporte ni clases de
// error; qué se lanza, y con qué texto, lo decide cada quien.
import { esIdentificadorMae } from "../comun/ids.ts";

export interface RpcRequest<M extends string, P, I extends number | string = number> {
  jsonrpc: "2.0";
  id: I;
  method: M;
  params: P;
}

/** La petición de `method`. Sin `params` (undefined), la clave no va. */
export function rpcRequest<M extends string, P, I extends number | string = number>(
  method: M,
  params: P,
  id: I = 1 as I,
): RpcRequest<M, P, I> {
  return {
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  } as RpcRequest<M, P, I>;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** El data.kind de un objeto `error`, solo si es un identificador de MAE (nunca texto libre). */
export function rpcErrorKind(error: unknown): string | undefined {
  const data = isObject(error) ? error["data"] : undefined;
  const kind = isObject(data) ? data["kind"] : undefined;
  return typeof kind === "string" && esIdentificadorMae(kind) ? kind : undefined;
}

/** Lo que es una respuesta. «invalid» dice en `at` qué le falta: ser un objeto, la versión o algo. */
export type RpcResponse =
  | { status: "result"; result: unknown }
  | { status: "error"; error: unknown; kind: string | undefined }
  | { status: "invalid"; at: "" | ".jsonrpc" | ".result" };

/**
 * Lee una respuesta: exige un objeto con jsonrpc «2.0»; con la clave `error` (valga lo que valga) es
 * una negativa; sin ella, hace falta `result`. El id no se mira: por HTTP va una petición por respuesta.
 */
export function readRpcResponse(response: unknown): RpcResponse {
  if (!isObject(response)) return { status: "invalid", at: "" };
  if (response["jsonrpc"] !== "2.0") return { status: "invalid", at: ".jsonrpc" };
  if ("error" in response) {
    const error = response["error"];
    return { status: "error", error, kind: rpcErrorKind(error) };
  }
  if (!("result" in response)) return { status: "invalid", at: ".result" };
  return { status: "result", result: response["result"] };
}
