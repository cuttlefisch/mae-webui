// SPDX-License-Identifier: GPL-3.0-or-later
// Cómo abre el SharedWorker cada conexión (src/editor/conector.ts): por C en el mismo origen, o por el
// puente; y que el token nunca va a otro origen.
import { describe, expect, it } from "vitest";
import type { WebSocketMinimo } from "../../src/editor/conexion.ts";
import { conectorPara, esDelPuente, urlC } from "../../src/editor/conector.ts";

const ORIGEN = "http://127.0.0.1:5179/src/editor/trabajador-compartido.ts?worker_file&type=module";

describe("el conector del SharedWorker", () => {
  it("la ruta de C, en el origen del SharedWorker, por ws: o wss:", () => {
    expect(urlC("/mae/ws?editor=a&kb=b", ORIGEN)).toBe("ws://127.0.0.1:5179/mae/ws?editor=a&kb=b");
    expect(urlC("/mae/ws", "https://editor.example/x")).toBe("wss://editor.example/mae/ws");
  });

  it("una ruta que llevaría a otro origen no se abre", () => {
    for (const malo of [
      "//otro.example/mae/ws",
      "http://otro.example/mae/ws",
      "https://127.0.0.1:5179/mae/ws",
    ]) {
      expect(() => urlC(malo, ORIGEN), malo).toThrow(/mismo origen/);
    }
  });

  it("con C, ni el token ni la petición del ticket salen a otro origen: falla antes de pedir nada", async () => {
    const pedidos: string[] = [];
    let tokens = 0;
    const conectar = conectorPara({ editor: "editor-a", url: "//otro.example/mae/ws" }, ORIGEN, {
      fuente: () => ({
        token: () => {
          tokens++;
          return Promise.resolve("a.b.c");
        },
      }),
      pedir: (u) => {
        pedidos.push(u);
        return Promise.reject(new Error("no"));
      },
      crearWebSocket: () => {
        throw new Error("no se abre");
      },
    });
    await expect(conectar()).rejects.toThrow(/mismo origen/);
    expect(tokens).toBe(0);
    expect(pedidos).toEqual([]);
  });

  it("con C, el ticket se pide al mismo origen con el token de la fuente del editor", async () => {
    const pedidos: { url: string; auth: string | undefined }[] = [];
    const editores: string[] = [];
    const conectar = conectorPara(
      { editor: "editor-b", url: "/mae/ws?editor=editor-b&kb=k" },
      ORIGEN,
      {
        fuente: (editor, origen) => {
          editores.push(`${editor} ${origen}`);
          return { token: () => Promise.resolve("a.b.c") };
        },
        pedir: (u, i) => {
          pedidos.push({ url: u, auth: i.headers?.["Authorization"] });
          return Promise.resolve({ status: 403, text: () => Promise.resolve("{}") });
        },
      },
    );
    await expect(conectar()).rejects.toThrow(/403/);
    expect(editores).toEqual([`editor-b ${ORIGEN}`]);
    expect(pedidos).toEqual([
      { url: "http://127.0.0.1:5179/mae/ws/ticket?editor=editor-b&kb=k", auth: "Bearer a.b.c" },
    ]);
  });

  it("la URL del puente se abre tal cual, sin token", async () => {
    expect(esDelPuente("ws://127.0.0.1:9474/editor-a")).toBe(true);
    expect(esDelPuente("/mae/ws")).toBe(false);
    const abiertas: [string, string[] | undefined][] = [];
    const conectar = conectorPara(
      { editor: "editor-a", url: "ws://127.0.0.1:9474/editor-a" },
      ORIGEN,
      {
        fuente: () => {
          throw new Error("el puente no usa tokens");
        },
        crearWebSocket: (u, p) => {
          abiertas.push([u, p]);
          // Se cierra sin abrir: basta para ver qué URL se abrió.
          return {
            readyState: 3,
            send: () => undefined,
            close: () => undefined,
            addEventListener: (tipo: string, f: (e: { code: number; reason: string }) => void) => {
              if (tipo === "close") {
                setTimeout(() => {
                  f({ code: 1006, reason: "" });
                }, 0);
              }
            },
          } as unknown as WebSocketMinimo;
        },
      },
    );
    await expect(conectar()).rejects.toThrow(/antes de abrir/);
    expect(abiertas).toEqual([["ws://127.0.0.1:9474/editor-a", undefined]]);
  });
});
