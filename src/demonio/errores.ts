// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que trae un error de MAE además del código y el texto: error.data, si es un objeto, y su tipo
// (data.kind), por el que se decide, nunca por el texto. Lo usan la conexión de Node
// (ErrorDemonio) y el proveedor del navegador (ErrorMae): una sola lectura, para que no diverjan.

/** error.data, si es un objeto (no una lista ni un valor suelto). */
export function datosDeError(data: unknown): Record<string, unknown> | undefined {
  return typeof data === "object" && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : undefined;
}

/** data.kind, si es texto. */
export function tipoDeError(datos: Record<string, unknown> | undefined): string | undefined {
  const tipo = datos?.["kind"];
  return typeof tipo === "string" ? tipo : undefined;
}
