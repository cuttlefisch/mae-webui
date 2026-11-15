// SPDX-License-Identifier: GPL-3.0-or-later
// Cómo abre el SharedWorker cada conexión (src/editor/conector.ts): por C en el mismo origen, el único
// transporte; y que el token nunca va a otro origen.
import { describe, expect, it } from "vitest";
import { conectorPara, urlC } from "../../src/editor/conector.ts";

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

  it("una URL absoluta, como la del puente de desarrollo (ya quitado), no se abre: ni token, ni ticket, ni WebSocket", async () => {
    for (const url of ["ws://127.0.0.1:9474/editor-a", "ws://127.0.0.1:5179/mae/ws"]) {
      let tokens = 0;
      const pedidos: string[] = [];
      const abiertas: string[] = [];
      const conectar = conectorPara({ editor: "editor-a", url }, ORIGEN, {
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
        crearWebSocket: (u) => {
          abiertas.push(u);
          throw new Error("no se abre");
        },
      });
      // ws: en una página http: es otro origen (otro esquema): ni por el puerto de Vite vale.
      await expect(conectar(), url).rejects.toThrow(/mismo origen/);
      expect([tokens, pedidos, abiertas], url).toEqual([0, [], []]);
    }
  });
});
