// Una subida a WebSocket de un cliente que no cierra su lado (allowHalfOpen), y cuántas conexiones
// le quedan al servidor: para probar que una subida rechazada no se queda con un socket para siempre.
import type { Server } from "node:http";
import { connect, type Socket } from "node:net";

/** Sube a `ruta` y espera la respuesta entera (hasta el FIN del servidor), sin cerrar su lado. */
export function subidaMedioAbierta(
  puerto: number,
  ruta: string,
): Promise<{ respuesta: string; cliente: Socket }> {
  return new Promise((ok, mal) => {
    const cliente = connect({ host: "127.0.0.1", port: puerto, allowHalfOpen: true });
    let respuesta = "";
    cliente.on("data", (b: Buffer) => {
      respuesta += b.toString("latin1");
    });
    cliente.once("end", () => {
      ok({ respuesta, cliente });
    });
    cliente.once("error", mal);
    cliente.write(
      `GET ${ruta} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
    );
  });
}

/** Las conexiones del servidor, cuando llegan a `n` o, si no, pasado `plazoMs`. */
export async function conexionesHasta(s: Server, n: number, plazoMs: number): Promise<number> {
  const fin = Date.now() + plazoMs;
  for (;;) {
    const c = await new Promise<number>((ok, mal) => {
      s.getConnections((e, k) => {
        if (e) mal(e);
        else ok(k);
      });
    });
    if (c === n || Date.now() > fin) return c;
    await new Promise((r) => setTimeout(r, 20));
  }
}
