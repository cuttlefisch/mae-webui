// SPDX-License-Identifier: GPL-3.0-or-later
// Puente de desarrollo: un WebSocket en el bucle local por el que el navegador habla con
// mae-daemon mientras MAE no tenga el suyo. Cada conexión del navegador es una sesión
// del demonio con la identidad desechable del editor que pide la ruta (/editor-a, /editor-b…), y el
// sobre pasa tal cual: un objeto JSON-RPC por mensaje de texto, en los dos sentidos. Nunca se
// despliega y nunca habla con otro demonio que el del entorno (ADR-0004, enmienda).
//
// Quién puede conectarse: solo páginas servidas por el servidor de Vite del entorno. Un WebSocket no
// pasa por CORS, así que cualquier web abierta en el navegador podría conectarse al puerto local y
// editar como editor-a: por eso se exige la cabecera Origin (la pone el navegador, una página no la
// puede cambiar) y que sea la de Vite. La cabecera Host se exige también (127.0.0.1 o localhost con
// el puerto del puente), contra el cambio de DNS a 127.0.0.1. Un proceso local puede falsear las dos,
// pero ese ya puede leer las claves (son del mismo usuario).
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type { ConexionDemonio } from "../src/demonio/conexion.ts";
import { MAX_CUERPO } from "../src/demonio/marcos.ts";
import { EDITORES, type Editor } from "./entorno.ts";

/** Lo que el puente usa de una sesión con el demonio (en las pruebas unitarias, una de mentira). */
export type SesionDemonio = Pick<ConexionDemonio, "enviar" | "alRecibir" | "alMorir" | "cerrar">;

export interface OpcionesPuente {
  /** 0 para que el sistema elija uno (pruebas). Siempre en 127.0.0.1. */
  puerto: number;
  /** Los orígenes de página que pueden conectarse ("http://127.0.0.1:5179"). */
  origenes: readonly string[];
  /** Abre una sesión con el demonio como `editor`. */
  abrir: (editor: Editor) => Promise<SesionDemonio>;
  /** La huella ("SHA256:…") de la clave de `editor`: la da el método local puente/identidad. */
  identidad: (editor: Editor) => string;
}

export interface Puente {
  puerto: number;
  /** Los WebSocket abiertos ahora mismo. */
  abiertos(): number;
  /** Deja de aceptar y cierra cada WebSocket (y con él su sesión); resuelve cuando están cerrados. */
  cerrar(): Promise<void>;
}

/** Los orígenes del servidor de Vite del entorno, en su puerto. */
export function origenesDeVite(puertoVite: number): string[] {
  return [`http://127.0.0.1:${String(puertoVite)}`, `http://localhost:${String(puertoVite)}`];
}

type Cabeceras = Record<string, string | string[] | undefined>;

/**
 * Si una petición de conexión vale, el editor que pide; si no, el estado HTTP con que se rechaza.
 * Se decide antes de abrir nada con el demonio.
 */
export function decidir(
  ruta: string | undefined,
  cabeceras: Cabeceras,
  puerto: number,
  origenes: readonly string[],
): { editor: Editor } | { estado: number; motivo: string } {
  const host = cabeceras["host"];
  if (host !== `127.0.0.1:${String(puerto)}` && host !== `localhost:${String(puerto)}`) {
    return { estado: 403, motivo: "Host no es el del puente" };
  }
  const origen = cabeceras["origin"];
  if (typeof origen !== "string" || !origenes.includes(origen)) {
    return { estado: 403, motivo: "Origin no permitido" };
  }
  const editor = EDITORES.find((e) => ruta === `/${e}`);
  if (editor === undefined) return { estado: 404, motivo: "ruta sin editor" };
  return { editor };
}

/**
 * El motivo de cierre de un WebSocket cabe en 123 bytes de UTF-8; se corta por caracteres. Recorre
 * solo lo que cabe: el motivo puede traer texto de la página (el identificador de un mensaje
 * rechazado) de hasta MAX_CUERPO bytes, y no puede costar más que eso.
 */
export function motivoCorto(motivo: string): string {
  let bytes = 0;
  let fin = 0;
  for (const c of motivo) {
    bytes += Buffer.byteLength(c, "utf8");
    if (bytes > 123) break;
    fin += c.length;
  }
  return motivo.slice(0, fin);
}

function negar(socket: Duplex, estado: number, motivo: string): void {
  const texto = estado === 403 ? "Forbidden" : "Not Found";
  // El servidor HTTP deja los sockets medio abiertos: con solo end(), un cliente que no cierra su
  // lado lo mantendría abierto para siempre (y cerrar() no terminaría nunca).
  socket.once("finish", () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${String(estado)} ${texto}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n` +
      `Content-Length: ${String(Buffer.byteLength(motivo))}\r\n\r\n${motivo}`,
  );
}

function cerrarWs(ws: WebSocket, codigo: number, motivo: string): void {
  if (ws.readyState === ws.CLOSING || ws.readyState === ws.CLOSED) return;
  ws.close(codigo, motivoCorto(motivo));
}

/** Lo que puede esperar, en bytes, hasta que hay sesión: lo que cabe en un marco del demonio. */
export const MAX_ESPERA = MAX_CUERPO;

/** El objeto JSON-RPC de un mensaje del navegador, o el código y motivo con que se cierra. */
export function leerMensaje(
  datos: RawData,
  binario: boolean,
): { mensaje: Record<string, unknown> } | { codigo: number; motivo: string } {
  if (binario || !Buffer.isBuffer(datos)) return { codigo: 1003, motivo: "solo mensajes de texto" };
  let m: unknown;
  try {
    m = JSON.parse(datos.toString("utf8"));
  } catch {
    return { codigo: 1007, motivo: "el mensaje no es JSON" };
  }
  if (typeof m !== "object" || m === null || Array.isArray(m)) {
    return { codigo: 1008, motivo: "un objeto JSON-RPC por mensaje" };
  }
  return { mensaje: m as Record<string, unknown> };
}

/**
 * Atiende un WebSocket ya aceptado: abre su sesión con el demonio y pasa el sobre. Lo que el
 * navegador mande antes de tener sesión espera en orden (hasta MAX_ESPERA bytes). No se pausa el
 * WebSocket para esperar: en pausa no leería el cierre del navegador.
 */
/**
 * El único método que el puente contesta él mismo, sin pasarlo al demonio: la huella de la sesión. El
 * navegador la necesita para su identificador de cliente y no tiene la clave; MAE no tiene un
 * método que diga a una sesión quién es. Fuera del desarrollo no existe.
 */
export const METODO_IDENTIDAD = "puente/identidad";

function atender(
  ws: WebSocket,
  abrir: Promise<SesionDemonio>,
  identidad: { editor: Editor; huella: string },
): void {
  const espera: Record<string, unknown>[] = [];
  let bytesEnEspera = 0;
  let sesion: SesionDemonio | undefined;
  let cerrado = false;

  const entregar = (m: Record<string, unknown>) => {
    try {
      sesion?.enviar(m);
    } catch (e) {
      cerrarWs(ws, 1008, e instanceof Error ? e.message : String(e));
    }
  };

  // Sin este oyente, un error del WebSocket (un mensaje más grande que maxPayload, por ejemplo)
  // tumbaría el proceso. ws cierra él mismo la conexión, con su código (1009 en ese caso).
  ws.on("error", () => undefined);
  ws.on("close", () => {
    cerrado = true;
    sesion?.cerrar();
  });
  ws.on("message", (datos: RawData, binario: boolean) => {
    // Tras decidir cerrar, ws aún entrega lo que ya venía de camino: no pasa.
    if (ws.readyState !== ws.OPEN) return;
    const leido = leerMensaje(datos, binario);
    if ("codigo" in leido) {
      cerrarWs(ws, leido.codigo, leido.motivo);
      return;
    }
    if (leido.mensaje["method"] === METODO_IDENTIDAD) {
      ws.send(
        JSON.stringify({ jsonrpc: "2.0", id: leido.mensaje["id"] ?? null, result: identidad }),
      );
      return;
    }
    if (sesion) {
      entregar(leido.mensaje);
      return;
    }
    bytesEnEspera += Buffer.isBuffer(datos) ? datos.length : 0;
    if (bytesEnEspera > MAX_ESPERA) {
      cerrarWs(ws, 1008, "demasiado en espera de la sesión con el demonio");
      return;
    }
    espera.push(leido.mensaje);
  });

  abrir.then(
    (s) => {
      if (cerrado) {
        s.cerrar();
        return;
      }
      sesion = s;
      s.alRecibir((m) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
      });
      s.alMorir((e) => {
        cerrarWs(ws, 1011, `demonio: ${e.message}`);
      });
      for (const m of espera.splice(0)) {
        if (ws.readyState !== ws.OPEN) break;
        entregar(m);
      }
    },
    (e: unknown) => {
      cerrarWs(
        ws,
        1011,
        `sin sesión con el demonio: ${e instanceof Error ? e.message : String(e)}`,
      );
    },
  );
}

export function arrancarPuente(op: OpcionesPuente): Promise<Puente> {
  const wss = new WebSocketServer({
    noServer: true,
    // Lo mismo que admite un marco del demonio: más grande no pasaría de todos modos.
    maxPayload: MAX_CUERPO,
    perMessageDeflate: false,
  });
  const servidor: Server = createServer((_req, res) => {
    res.writeHead(426, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("solo WebSocket");
  });
  let puerto = 0;

  servidor.on("upgrade", (req: IncomingMessage, socket: Duplex, cabeza: Buffer) => {
    socket.on("error", () => socket.destroy());
    const d = decidir(req.url, req.headers, puerto, op.origenes);
    if ("estado" in d) {
      negar(socket, d.estado, d.motivo);
      return;
    }
    // Primero el saludo WebSocket (ws lo valida entero) y después la sesión: si fuera al revés, un
    // saludo que ws rechaza dejaría la sesión abierta.
    // Un abrir que falla sin promesa (una clave que no está) es un rechazo más, no un error suelto
    // que tumbe el proceso.
    const editor = d.editor;
    wss.handleUpgrade(req, socket, cabeza, (ws) => {
      const sesion = Promise.resolve().then(() => op.abrir(editor));
      atender(ws, sesion, { editor, huella: op.identidad(editor) });
    });
  });

  return new Promise((resolver, rechazar) => {
    servidor.once("error", rechazar);
    servidor.listen(op.puerto, "127.0.0.1", () => {
      servidor.off("error", rechazar);
      servidor.on("error", (e) => {
        console.error("puente:", e);
      });
      puerto = (servidor.address() as AddressInfo).port;
      resolver({
        puerto,
        abiertos: () => wss.clients.size,
        cerrar: async () => {
          // Al cerrar cada WebSocket se cierra su sesión (y la que aún se está abriendo, al llegar).
          const cerrados = [...wss.clients].map((ws) => once(ws, "close"));
          for (const ws of wss.clients) ws.terminate();
          const servidorCerrado = new Promise<void>((hecho) => {
            servidor.close(() => {
              hecho();
            });
          });
          // También las conexiones HTTP a medio llegar: sin esto, una petición de WebSocket que
          // termina de llegar después abriría una sesión, y cerrar() esperaría a esa conexión.
          servidor.closeAllConnections();
          await Promise.all([...cerrados, servidorCerrado]);
        },
      });
    });
  });
}
