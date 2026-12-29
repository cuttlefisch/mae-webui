// SPDX-License-Identifier: GPL-3.0-or-later
// El sobre JSON-RPC 2.0 del cliente (src/editor/rpc.ts) y lo que lanza unwrapResponse.
import { describe, expect, it } from "vitest";
import { readRpcResponse, rpcErrorKind, rpcRequest } from "../../src/editor/rpc.ts";
import { ErrorRevision, FormaInvalida, unwrapResponse } from "../../src/editor/revisiones.ts";

const refusal = (data?: unknown, code = -32603) => ({
  jsonrpc: "2.0",
  id: 1,
  error: { code, message: "texto de MAE", ...(data === undefined ? {} : { data }) },
});

function thrown(f: () => unknown): unknown {
  try {
    f();
  } catch (e) {
    return e;
  }
  throw new Error("no lanzó");
}

describe("rpcRequest", () => {
  it("arma el sobre con las claves en orden y el id 1 por omisión", () => {
    expect(JSON.stringify(rpcRequest("kb/query.get", { kb_id: "k" }))).toBe(
      '{"jsonrpc":"2.0","id":1,"method":"kb/query.get","params":{"kb_id":"k"}}',
    );
  });
  it("admite un id propio, también de texto", () => {
    expect(rpcRequest("session/renew", {}, "r-2").id).toBe("r-2");
    expect(rpcRequest("m", {}, 7).id).toBe(7);
  });
  it("sin params no pone la clave", () => {
    expect(Object.keys(rpcRequest("m", undefined, 3))).toEqual(["jsonrpc", "id", "method"]);
  });
});

describe("readRpcResponse y unwrapResponse", () => {
  it("da el resultado, también si es null", () => {
    for (const result of [{ a: 1 }, null]) {
      const r = { jsonrpc: "2.0", id: 1, result };
      expect(readRpcResponse(r)).toEqual({ status: "result", result });
      expect(unwrapResponse(r, "m")).toEqual(result);
    }
  });

  it("no mira el id", () => {
    expect(unwrapResponse({ jsonrpc: "2.0", id: 99, result: 5 }, "m")).toBe(5);
  });

  it.each([
    ["sin cuerpo JSON", undefined, "m"],
    ["un texto", "<html>", "m"],
    ["null", null, "m"],
    ["una lista", [], "m"],
    ["sin versión", { result: 1 }, "m.jsonrpc"],
    ["otra versión, aun con error", { jsonrpc: "1.0", error: {} }, "m.jsonrpc"],
    ["sin result ni error", { jsonrpc: "2.0", id: 1 }, "m.result"],
  ])("%s es FormaInvalida", (_, response, path) => {
    expect(readRpcResponse(response).status).toBe("invalid");
    const e = thrown(() => unwrapResponse(response, "m"));
    expect(e).toBeInstanceOf(FormaInvalida);
    expect((e as FormaInvalida).ruta).toBe(path);
  });

  it("una negativa con data.kind es ErrorRevision con ese kind, su código y sus datos", () => {
    const r = refusal({ kind: "not_member", missing: ["x"] });
    expect(readRpcResponse(r)).toMatchObject({ status: "error", kind: "not_member" });
    const e = thrown(() => unwrapResponse(r, "m")) as ErrorRevision;
    expect(e).toBeInstanceOf(ErrorRevision);
    expect(e.message).toBe("m: not_member");
    expect(e.codigo).toBe(-32603);
    expect(e.datos).toEqual({ kind: "not_member", missing: ["x"] });
  });

  it.each([
    ["sin data", refusal()],
    ["con un kind que no es un identificador", refusal({ kind: "Texto libre\n" })],
    ["con un kind que no es texto", refusal({ kind: 3 })],
    ["método que no existe (-32601)", refusal(undefined, -32601)],
    ["error null", { jsonrpc: "2.0", error: null }],
    ["error junto a result", { jsonrpc: "2.0", error: {}, result: 1 }],
  ])("una negativa %s no tiene kind", (_, r) => {
    expect(readRpcResponse(r)).toMatchObject({ status: "error", kind: undefined });
    const e = thrown(() => unwrapResponse(r, "m")) as ErrorRevision;
    expect(e).toBeInstanceOf(ErrorRevision);
    expect(e.kind).toBe("desconocido");
  });

  it("-32601 conserva su código", () => {
    const e = thrown(() => unwrapResponse(refusal(undefined, -32601), "m")) as ErrorRevision;
    expect(e.codigo).toBe(-32601);
  });
});

describe("rpcErrorKind", () => {
  it("solo da un identificador de data.kind y nunca lanza", () => {
    expect(rpcErrorKind({ data: { kind: "kb_withdrawn" } })).toBe("kb_withdrawn");
    for (const e of [undefined, null, "x", [], {}, { data: null }, { data: { kind: "No" } }])
      expect(rpcErrorKind(e)).toBeUndefined();
  });
});
