// SPDX-License-Identifier: GPL-3.0-or-later
import { createServer as servidorTcp, type AddressInfo } from "node:net";
import { createServer, type TLSSocket } from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConexionDemonio,
  ErrorDemonio,
  HuellaDemonioDistinta,
  PREFIJO_PEDIR,
  type OpcionesConexion,
} from "../../src/demonio/conexion.ts";
import { crearIdentidad } from "../../src/demonio/identidad.ts";
import { enmarcar, LectorMarcos } from "../../src/demonio/marcos.ts";

const demonio = crearIdentidad("demonio");
const cliente = crearIdentidad("editor");
const cerrar: (() => void)[] = [];
afterEach(() => {
  for (const c of cerrar.splice(0)) c();
});

interface Falso {
  opciones: OpcionesConexion;
  /** Los mensajes que el falso recibió, por orden. */
  recibidos: unknown[];
  /** Bytes recibidos tras el saludo TLS. */
  bytes: () => number;
  socket: () => Promise<TLSSocket>;
}

/** Un demonio falso con mTLS: responde a cada mensaje con lo que diga `responder`. */
async function falso(
  responder: (m: Record<string, unknown>, s: TLSSocket) => void,
  tls: { maxVersion?: "TLSv1.2" } = {},
): Promise<Falso> {
  const recibidos: unknown[] = [];
  let bytes = 0;
  let resolverSocket: (s: TLSSocket) => void = () => undefined;
  const socket = new Promise<TLSSocket>((r) => (resolverSocket = r));
  const servidor = createServer(
    {
      key: demonio.clave,
      cert: demonio.certificado,
      requestCert: true,
      rejectUnauthorized: false,
      ...(tls.maxVersion ? { minVersion: "TLSv1.2" as const, maxVersion: tls.maxVersion } : {}),
    },
    (s) => {
      resolverSocket(s);
      const lector = new LectorMarcos();
      s.on("data", (t: Buffer) => {
        bytes += t.length;
        for (const m of lector.empujar(t)) {
          recibidos.push(m);
          responder(m as Record<string, unknown>, s);
        }
      });
      s.on("error", () => undefined);
    },
  );
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  cerrar.push(() => servidor.close());
  return {
    opciones: {
      host: "127.0.0.1",
      puerto: (servidor.address() as AddressInfo).port,
      clave: cliente.clave,
      certificado: cliente.certificado,
      huellaDemonio: demonio.huella,
    },
    recibidos,
    bytes: () => bytes,
    socket: () => socket,
  };
}

/** Escribe cada marco en dos trozos (la cabecera y el cuerpo llegan por separado), uno tras otro. */
async function escribirPartidos(s: TLSSocket, ms: unknown[]): Promise<void> {
  for (const m of ms) {
    const b = enmarcar(m);
    const corte = b.indexOf("\r\n\r\n") + 2;
    s.write(b.subarray(0, corte));
    await new Promise((r) => setTimeout(r, 5));
    s.write(b.subarray(corte));
  }
}

describe("conexión con mae-daemon", () => {
  it("con la huella fijada: peticiones, respuestas partidas y notificaciones", async () => {
    const f = await falso((m, s) => {
      if (m["method"] === "$/ping") {
        void escribirPartidos(s, [
          { jsonrpc: "2.0", method: "notifications/x", params: { n: 1 } },
          { jsonrpc: "2.0", id: m["id"], result: "pong" },
        ]);
      }
    });
    const c = await ConexionDemonio.abrir(f.opciones);
    cerrar.push(() => {
      c.cerrar();
    });
    const otros: unknown[] = [];
    c.alRecibir((m) => {
      otros.push(m);
    });
    await expect(c.pedir("$/ping")).resolves.toBe("pong");
    expect(f.recibidos).toEqual([{ jsonrpc: "2.0", id: `${PREFIJO_PEDIR}1`, method: "$/ping" }]);
    expect(otros).toEqual([{ jsonrpc: "2.0", method: "notifications/x", params: { n: 1 } }]);
  });

  it("con otra huella: rechaza sin enviar un solo byte", async () => {
    const f = await falso(() => undefined);
    const otra = crearIdentidad("otro").huella;
    await expect(
      ConexionDemonio.abrir({ ...f.opciones, huellaDemonio: otra }),
    ).rejects.toBeInstanceOf(HuellaDemonioDistinta);
    await new Promise((r) => setTimeout(r, 50));
    expect(f.bytes()).toBe(0);
  });

  it("un error del demonio rechaza con su código; las peticiones se emparejan por id", async () => {
    const f = await falso((m, s) => {
      if (m["method"] === "malo") {
        s.write(enmarcar({ jsonrpc: "2.0", id: m["id"], error: { code: -32603, message: "no" } }));
      } else {
        // La respuesta a la primera llega después que la de la segunda.
        setTimeout(
          () => s.write(enmarcar({ jsonrpc: "2.0", id: m["id"], result: m["method"] })),
          20,
        );
      }
    });
    const c = await ConexionDemonio.abrir(f.opciones);
    cerrar.push(() => {
      c.cerrar();
    });
    const lenta = c.pedir("lenta");
    const error = c.pedir("malo").catch((e: unknown) => e);
    await expect(lenta).resolves.toBe("lenta");
    const e = await error;
    expect(e).toBeInstanceOf(ErrorDemonio);
    expect((e as ErrorDemonio).codigo).toBe(-32603);
  });

  it("un error con data lleva su tipo (data.kind) y sus datos; uno sin data o con data que no es un objeto, no", async () => {
    const respuestas: Record<string, unknown> = {
      param: { code: -32602, message: "x", data: { kind: "invalid_params", param: "after" } },
      sin: { code: -32602, message: "x" },
      lista: { code: -32602, message: "x", data: ["invalid_params"] },
      texto: { code: -32602, message: "x", data: "invalid_params" },
      otro: { code: -32602, message: "x", data: { kind: 7, param: "x" } },
    };
    const f = await falso((m, s) => {
      s.write(enmarcar({ jsonrpc: "2.0", id: m["id"], error: respuestas[String(m["method"])] }));
    });
    const c = await ConexionDemonio.abrir(f.opciones);
    cerrar.push(() => {
      c.cerrar();
    });
    const error = (metodo: string): Promise<ErrorDemonio> =>
      c.pedir(metodo).then(
        () => {
          throw new Error(`${metodo}: no falló`);
        },
        (e: unknown) => e as ErrorDemonio,
      );
    const e = await error("param");
    expect(e).toBeInstanceOf(ErrorDemonio);
    expect([e.codigo, e.tipo, e.datos]).toEqual([
      -32602,
      "invalid_params",
      { kind: "invalid_params", param: "after" },
    ]);
    // Un data objeto con un kind que no es texto: se guardan los datos, pero no tiene tipo.
    const o = await error("otro");
    expect([o.tipo, o.datos]).toEqual([undefined, { kind: 7, param: "x" }]);
    for (const m of ["sin", "lista", "texto"]) {
      const o = await error(m);
      expect([o.tipo, o.datos], m).toEqual([undefined, undefined]);
    }
  });

  it("si el demonio cierra, lo pendiente y lo nuevo se rechazan y alMorir avisa una vez", async () => {
    const f = await falso((_m, s) => {
      s.end();
    });
    const c = await ConexionDemonio.abrir(f.opciones);
    const muertes: Error[] = [];
    c.alMorir((e) => muertes.push(e));
    await expect(c.pedir("x")).rejects.toThrow();
    await expect(c.pedir("y")).rejects.toThrow();
    expect(() => {
      c.enviar({ jsonrpc: "2.0", method: "z" });
    }).toThrow();
    expect(muertes).toHaveLength(1);
    const tarde: Error[] = [];
    c.alMorir((e) => tarde.push(e));
    expect(tarde).toHaveLength(1);
  });

  it("un marco roto o algo que no es un objeto JSON-RPC matan la conexión", async () => {
    for (const basura of [Buffer.from("Content-Length: x\r\n\r\n"), enmarcar([1, 2])]) {
      const f = await falso((_m, s) => {
        s.write(basura);
      });
      const c = await ConexionDemonio.abrir(f.opciones);
      await expect(c.pedir("x")).rejects.toThrow();
    }
  });

  it("si el saludo TLS no llega, rechaza al vencer el plazo", async () => {
    const mudo = servidorTcp(() => undefined);
    await new Promise<void>((r) => mudo.listen(0, "127.0.0.1", r));
    cerrar.push(() => mudo.close());
    const puerto = (mudo.address() as AddressInfo).port;
    const f = await falso(() => undefined);
    await expect(ConexionDemonio.abrir({ ...f.opciones, puerto, plazoMs: 150 })).rejects.toThrow(
      /a tiempo/,
    );
  });

  it("los identificadores de pedir y los de enviar nunca se cruzan", async () => {
    const f = await falso((m, s) => {
      setTimeout(() => s.write(enmarcar({ jsonrpc: "2.0", id: m["id"], result: m["method"] })), 5);
    });
    const c = await ConexionDemonio.abrir(f.opciones);
    cerrar.push(() => {
      c.cerrar();
    });
    const ajenos: unknown[] = [];
    c.alRecibir((m) => {
      ajenos.push(m);
    });
    // Un mensaje del puente con id 1 y una petición propia, a la vez.
    c.enviar({ jsonrpc: "2.0", id: 1, method: "del-navegador" });
    await expect(c.pedir("propia")).resolves.toBe("propia");
    await new Promise((r) => setTimeout(r, 30));
    expect(ajenos).toEqual([{ jsonrpc: "2.0", id: 1, result: "del-navegador" }]);
    expect(() => {
      c.enviar({ jsonrpc: "2.0", id: `${PREFIJO_PEDIR}9`, method: "x" });
    }).toThrow(/reservado/);
    // Tampoco el de una petición propia en curso: es justo el que robaría su respuesta.
    const enCurso = c.pedir("propia-2");
    expect(() => {
      c.enviar({ jsonrpc: "2.0", id: `${PREFIJO_PEDIR}2`, method: "ajena" });
    }).toThrow(/reservado/);
    await expect(enCurso).resolves.toBe("propia-2");
  });

  it("un oyente que falla corta la conexión con su error", async () => {
    const f = await falso((m, s) => {
      s.write(enmarcar({ jsonrpc: "2.0", method: "aviso" }));
      setTimeout(() => s.write(enmarcar({ jsonrpc: "2.0", id: m["id"], result: 1 })), 20);
    });
    const c = await ConexionDemonio.abrir(f.opciones);
    c.alRecibir(() => {
      throw new Error("oyente roto");
    });
    await expect(c.pedir("x")).rejects.toThrow(/oyente roto/);
  });

  it("el plazo del saludo se quita en cuanto la conexión se abre (no la corta después)", async () => {
    const f = await falso((m, s) => {
      s.write(enmarcar({ jsonrpc: "2.0", id: m["id"], result: "sí" }));
    });
    // Un temporizador de mentira: la prueba no depende de cuánto tarde el saludo TLS (antes, con un
    // plazo de 50 ms, una máquina cargada lo pasaba y la prueba caía sin venir a cuento).
    const puestos: unknown[] = [];
    const quitados: unknown[] = [];
    const temporizador = {
      poner: () => {
        const t = { plazo: puestos.length };
        puestos.push(t);
        return t;
      },
      quitar: (t: unknown) => {
        quitados.push(t);
      },
    };
    const c = await ConexionDemonio.abrir({ ...f.opciones, temporizador });
    cerrar.push(() => {
      c.cerrar();
    });
    expect(puestos).toHaveLength(1);
    expect(quitados).toHaveLength(1);
    expect(quitados[0]).toBe(puestos[0]);
    await expect(c.pedir("x")).resolves.toBe("sí");
  });

  it("con los temporizadores de siempre (los de la conexión de verdad), al abrir no queda ningún plazo", async () => {
    const f = await falso((m, s) => {
      s.write(enmarcar({ jsonrpc: "2.0", id: m["id"], result: "sí" }));
    });
    // Solo los temporizadores globales, de mentira (el TLS es de verdad): sin depender del reloj, se ve
    // que el plazo que pone la conexión por omisión se quita.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const c = await ConexionDemonio.abrir({ ...f.opciones, plazoMs: 50 });
      cerrar.push(() => {
        c.cerrar();
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("una petición que no cabe en un marco se rechaza, no se queda colgada", async () => {
    const f = await falso(() => undefined);
    const c = await ConexionDemonio.abrir(f.opciones);
    cerrar.push(() => {
      c.cerrar();
    });
    await expect(c.pedir("x", "y".repeat(11 * 1024 * 1024))).rejects.toThrow(/más de/);
  });

  it("un demonio que solo habla TLS 1.2 no se acepta", async () => {
    const f = await falso(() => undefined, { maxVersion: "TLSv1.2" });
    await expect(ConexionDemonio.abrir(f.opciones)).rejects.toThrow();
  });

  it("cuando la conexión muere a mitad de un trozo, lo que queda en él no se entrega", async () => {
    const f = await falso((_m, s) => {
      s.write(
        Buffer.concat([
          enmarcar({ jsonrpc: "2.0", method: "uno" }),
          enmarcar({ jsonrpc: "2.0", method: "dos" }),
        ]),
      );
    });
    const c = await ConexionDemonio.abrir(f.opciones);
    const vistos: unknown[] = [];
    c.alRecibir((m) => {
      vistos.push(m["method"]);
      throw new Error("roto");
    });
    await expect(c.pedir("x")).rejects.toThrow(/roto/);
    expect(vistos).toEqual(["uno"]);
  });
});
