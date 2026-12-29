// SPDX-License-Identifier: GPL-3.0-or-later
// El WebSocket del editor a través del servidor (ADR-0005, enmienda del 2026-11-21): el servidor tiene los tokens de la persona y el navegador no ve ninguno.
//
// - POST /_/ws/ticket: con la sesión, el Origin exacto de una página del editor, Sec-Fetch-Site (si lo
//   manda el navegador) y la cabecera propia X-Mae-Web, el servidor pide al demonio un ticket de un solo
//   uso (30 s, atado al Origin) con el token de la persona, y le da al navegador solo eso: {ticket,
//   expires_in}. Como mucho TICKETS_POR_MINUTO por persona (el demonio guarda además 8 sin usar por
//   principal).
// - GET /ws (la subida): la ruta exacta, el Origin exacto, los subprotocolos exactamente mae.v1 y
//   mae.ticket.<ticket>, una sesión viva y como mucho MAX_POR_PERSONA sockets de esa persona. Pasa al
//   demonio sin cookies ni token (el ticket va en el subprotocolo y lo comprueba el demonio). Desde la
//   subida, los bytes pasan tal cual en los dos sentidos: el servidor no lee el protocolo. Lo que manda
//   el navegador tiene un tope de bytes por persona y segundo; quien se pasa, se cierra (1008).
// - Cuando la sesión se acaba (salir, caducar, una renovación que falla), el servidor deja de pasar lo
//   del demonio, escribe al navegador una trama de cierre con CIERRE_SESION (4401, como el demonio para
//   un token que caducó) y corta. Si en ese momento iba una trama del demonio a medias, el navegador ve
//   un error de protocolo en vez del 4401: en los dos casos, al volver a pedir un ticket le dicen 401 y va
//   a entrar. Si el demonio se cae, 1014 (la pasarela recibió algo que no vale de arriba).
// - Al caducar el token del socket, el demonio cierra con 4401 y el editor pide otro ticket y vuelve a
//   subir; cuando el demonio acepte session/renew con un ticket (ADR-099, enmienda aprobada), el editor
//   renovará en el mismo socket con un ticket nuevo de aquí.
// - Nunca se fía de X-Forwarded-For: no lo mira.
import { request as pedirHttp, type IncomingMessage, type ServerResponse } from "node:http";
import { request as pedirHttps } from "node:https";
import type { Duplex } from "node:stream";
import {
  actividadDe,
  alDemonio,
  Cubos,
  desdeElEditor,
  responderJson,
  seFue,
  type FuenteDeSesiones,
} from "./guardas.ts";
import type { Quien } from "../../editor/oidc.ts";
import {
  dichoDemonio,
  SIN_RESPUESTA,
  type DichoDemonio,
  resultadoDeEstado,
  type Registro,
} from "./registro.ts";
import { esIdentificadorMae } from "../../comun/ids.ts";

export type { FuenteDeSesiones } from "./guardas.ts";

/** El cierre del servidor cuando la sesión se acabó: el del demonio para un token caducado. */
export const CIERRE_SESION = 4401;
/** El cierre cuando el demonio falla (IANA: la pasarela recibió una respuesta que no vale). */
export const CIERRE_DEMONIO = 1014;
/** El cierre de quien se pasa del tope de bytes (RFC 6455: Policy Violation). */
export const CIERRE_TOPE = 1008;
export const SUBPROTOCOLO = "mae.v1";
const TICKET = /^mae\.ticket\.[A-Za-z0-9_-]{43}$/;
export const MAX_POR_PERSONA = 8;
export const TICKETS_POR_MINUTO = 30;
/** Lo que el navegador puede mandar por persona: de media y de golpe. */
export const BYTES_POR_SEGUNDO = 1024 * 1024;
export const RAFAGA_BYTES = 16 * 1024 * 1024;
/** Lo más grande de la respuesta del demonio a /ws/ticket. */
const MAX_RESPUESTA_TICKET = 4096;
/** Las cabeceras de la subida que pasan al demonio, y las de su 101 que vuelven al navegador. */
const A_LA_SUBIDA = [
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-protocol",
  "sec-websocket-extensions",
];
const DE_LA_SUBIDA = ["sec-websocket-accept", "sec-websocket-protocol", "sec-websocket-extensions"];

export interface OpcionesWs {
  /** El origen del demonio (https en producción; http solo en las pruebas). */
  demonio: URL;
  /** Los orígenes de las páginas del editor, exactos. */
  origenes: readonly string[];
  sesiones: FuenteDeSesiones;
  /** El id de la sesión, de la cookie de la petición. */
  idDeSesion(req: IncomingMessage): string | null;
  maxPorPersona?: number;
  ticketsPorMinuto?: number;
  bytesPorSegundo?: number;
  rafagaBytes?: number;
  /**
   * Lo que se espera, tras mandar la trama de cierre, a que el navegador cierre su lado: después, el
   * socket se destruye (uno que no contesta no se queda con su sitio ni con su descriptor).
   */
  plazoCierreMs?: number;
  /**
   * El registro de actividad (registro.ts): una «edicion_ticket» por cada POST /_/ws/ticket, se dé o
   * no (nunca el ticket); una «edicion_conexion» al abrirse la tubería al demonio y otra al cerrarse,
   * con lo que duró, y una («rechazada») por cada subida que no llega a abrirse. Por conexión, no por
   * cambio: cada escritura la apunta el demonio. Con quién solo si ya se vio su sesión.
   */
  registro?: Registro;
}

/** PLAZO_CIERRE_MS: lo que se espera al navegador tras la trama de cierre. */
export const PLAZO_CIERRE_MS = 2_000;

/** El resultado de un estado que se manda, para el registro: la regla de todos los eventos (registro.ts). */
const resultadoDe = resultadoDeEstado;

/**
 * De una negativa del demonio a /ws/ticket, solo su tipo (kind, o error), y solo si es un identificador:
 * el editor decide con él (identity_not_bound, group_required…). Nada más del cuerpo.
 */
export function tipoDeNegativa(cuerpo: Buffer): { kind: string } | undefined {
  try {
    const o = JSON.parse(cuerpo.toString("utf8")) as Record<string, unknown> | null;
    const k = typeof o?.["kind"] === "string" ? o["kind"] : o?.["error"];
    return typeof k === "string" && esIdentificadorMae(k) ? { kind: k } : undefined;
  } catch {
    return undefined;
  }
}

/** Una trama de cierre del servidor (sin máscara, RFC 6455 §5.5.1): solo el código. */
export function tramaDeCierre(codigo: number): Buffer {
  const b = Buffer.alloc(4);
  b[0] = 0x88;
  b[1] = 2;
  b.writeUInt16BE(codigo, 2);
  return b;
}

/**
 * Contesta la subida con un estado HTTP y cierra. Como con la trama de cierre, el socket se destruye
 * pasado el plazo: el servidor HTTP de Node deja los sockets medio abiertos (allowHalfOpen), y un
 * cliente que no cierra su lado se quedaría con él (y la parada lo esperaría).
 */
export function rechazarSubida(socket: Duplex, estado: number, plazoMs: number): void {
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  socket.end(
    `HTTP/1.1 ${String(estado)} No\r\nConnection: close\r\n` +
      "Content-Length: 0\r\nCache-Control: private, no-store\r\n\r\n",
  );
  setTimeout(() => {
    socket.destroy();
  }, plazoMs).unref();
}

export function crearWs(o: OpcionesWs): {
  /** POST /_/ws/ticket: true si era esa ruta (y ya se contestó). */
  ticket(req: IncomingMessage, res: ServerResponse): boolean;
  /** La subida a /ws. */
  subida(req: IncomingMessage, socket: Duplex, cabeza: Buffer): void;
  cerrarTodo(): void;
  /** Las conexiones con el demonio abiertas ahora (las métricas; interno.ts). */
  readonly abiertas: number;
} {
  if (o.demonio.protocol !== "https:" && o.demonio.protocol !== "http:")
    throw new Error("el demonio tiene que ser http(s)");
  const plazoCierre = o.plazoCierreMs ?? PLAZO_CIERRE_MS;
  const negar = (socket: Duplex, estado: number) => {
    rechazarSubida(socket, estado, plazoCierre);
  };
  if (o.demonio.pathname !== "/" || o.demonio.search !== "" || o.demonio.hash !== "")
    throw new Error("el demonio es un origen, sin ruta");
  const origenes = new Set(o.origenes);
  const maxPorPersona = o.maxPorPersona ?? MAX_POR_PERSONA;
  const ticketsPorMinuto = o.ticketsPorMinuto ?? TICKETS_POR_MINUTO;
  const pedir = o.demonio.protocol === "https:" ? pedirHttps : pedirHttp;
  /** Los sockets abiertos de cada persona, y las subidas aún en curso (cuentan para el tope). */
  const porPersona = new Map<string, Set<Duplex>>();
  const enCurso = new Map<string, number>();
  /** Los cubos duran aunque se cierren los sockets: reconectar no los llena. */
  const cubosTicket = new Cubos(ticketsPorMinuto / 60, ticketsPorMinuto);
  const cubosBytes = new Cubos(
    o.bytesPorSegundo ?? BYTES_POR_SEGUNDO,
    o.rafagaBytes ?? RAFAGA_BYTES,
  );
  const todos = new Set<{ cortar(codigo: number): void }>();
  /**
   * Al parar (cerrarTodo): las subidas que esperan al demonio se cortan (503), y ninguna nueva empieza.
   * Si no, una que contestara después quedaría abierta, y con ella el servidor.
   */
  let cerrando = false;
  const aMedias = new Set<{ destroy(e?: Error): void }>();

  const ticket = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.url !== "/_/ws/ticket") return false;
    /** La sesión, cuando ya se vio: para el registro. */
    let vista: { id: string; quien: Quien } | null = null;
    /** Lo que contestó el demonio, desde que se le pidió el ticket. */
    let dicho: DichoDemonio | null = null;
    /** A la línea del registro: el estado que se mandó, o null si no se mandó nada. */
    const anotar = (estado: number | null) => {
      o.registro?.anotar({
        evento: "edicion_ticket",
        req,
        sesion: vista?.id ?? null,
        quien: vista?.quien ?? null,
        resultado: estado === null ? "error" : resultadoDe(estado),
        estado,
        demonio: dicho,
      });
    };
    /** Contesta (una vez) y lo anota: el estado que se manda, nunca el cuerpo (el ticket). */
    const contestar = (estado: number, cuerpo?: unknown) => {
      if (res.headersSent) return;
      // Si el navegador ya se fue (también con dos en tubería y la conexión cortada), no le llega: la
      // línea, sin estado.
      const llega = !seFue(res);
      responderJson(res, estado, cuerpo);
      anotar(llega ? estado : null);
    };
    if (req.method !== "POST") {
      contestar(405);
      return true;
    }
    const origen = req.headers.origin;
    if (origen === undefined || !desdeElEditor(req, origenes)) {
      contestar(403);
      return true;
    }
    const id = o.idDeSesion(req);
    const sesion = o.sesiones.de(id, actividadDe(req));
    if (sesion === null || id === null) {
      contestar(401);
      return true;
    }
    vista = { id, quien: sesion.quien };
    const sub = sesion.quien.sub;
    if (!cubosTicket.de(sub).tomar()) {
      contestar(429);
      return true;
    }
    void (async () => {
      const token = await sesion.token();
      // El navegador se fue mientras: no se pide un ticket que nadie va a recibir.
      if (seFue(res)) {
        anotar(null);
        return;
      }
      if (token === null) {
        contestar(401);
        return;
      }
      const arriba = pedir({
        ...alDemonio(o.demonio, "/ws/ticket"),
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, Origin: origen, "Content-Length": "0" },
      });
      dicho = SIN_RESPUESTA;
      arriba.on("timeout", () => {
        arriba.destroy(new Error("sin respuesta"));
      });
      arriba.on("error", (e) => {
        console.error(`servidor: /ws/ticket del demonio: ${e.name}`);
        contestar(502);
      });
      arriba.on("response", (r) => {
        dicho = dichoDemonio(r.headers);
        const trozos: Buffer[] = [];
        let largo = 0;
        r.on("data", (t: Buffer) => {
          largo += t.length;
          if (largo > MAX_RESPUESTA_TICKET) {
            r.destroy();
            contestar(502);
            return;
          }
          trozos.push(t);
        });
        // Una respuesta cortada a medias no es una respuesta.
        r.on("error", () => {
          contestar(502);
        });
        r.on("end", () => {
          if (res.headersSent) return;
          // El demonio no aceptó el token de la persona (401: para el editor, como sin sesión) o a la
          // persona (403: sin vincular, fuera del grupo…): su estado y su tipo, que el editor dice.
          if (r.statusCode === 401 || r.statusCode === 403) {
            contestar(r.statusCode, tipoDeNegativa(Buffer.concat(trozos)));
            return;
          }
          if (r.statusCode !== 200) {
            // Para quien opera el servidor: solo el estado (ni el cuerpo ni nada de la persona).
            console.error(`servidor: /ws/ticket del demonio: ${String(r.statusCode)}`);
            contestar(502);
            return;
          }
          try {
            const j = JSON.parse(Buffer.concat(trozos).toString("utf8")) as Record<string, unknown>;
            const t = j["ticket"];
            const exp = j["expires_in"];
            if (typeof t !== "string" || !TICKET.test(`mae.ticket.${t}`) || typeof exp !== "number")
              throw new Error("ticket");
            // Solo eso: nada más de lo que dijo el demonio llega al navegador.
            contestar(200, { ticket: t, expires_in: exp });
          } catch {
            console.error("servidor: /ws/ticket del demonio: un 200 sin la forma de un ticket");
            contestar(502);
          }
        });
      });
      arriba.end();
    })().catch(() => {
      // La renovación falló (sesiones.ts ya lo anotó): un fallo, como el del demonio.
      contestar(502);
    });
    return true;
  };

  const subida = (req: IncomingMessage, socket: Duplex, cabeza: Buffer): void => {
    socket.on("error", () => {
      socket.destroy();
    });
    /** La sesión, cuando ya se vio: para el registro. */
    let vista: { id: string; quien: Quien } | null = null;
    /** Lo que contestó el demonio, desde que se le pasó la subida: el id de la conexión. */
    let dicho: DichoDemonio | null = null;
    /**
     * Una subida que no llega a abrirse, al registro: el estado que se mandó, o null si el navegador
     * ya se había ido (no se mandó nada).
     */
    const rechazada = (estado: number | null) => {
      o.registro?.anotar({
        evento: "edicion_conexion",
        fase: "rechazada",
        req,
        sesion: vista?.id ?? null,
        quien: vista?.quien ?? null,
        resultado: estado === null ? "error" : resultadoDe(estado),
        estado,
        demonio: dicho,
      });
    };
    const negarla = (estado: number) => {
      negar(socket, estado);
      rechazada(estado);
    };
    if (req.method !== "GET" || req.url !== "/ws") {
      negarla(404);
      return;
    }
    if (cerrando) {
      negarla(503);
      return;
    }
    const origen = req.headers.origin;
    if (origen === undefined || !origenes.has(origen)) {
      negarla(403);
      return;
    }
    const protocolos = (req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((p) => p.trim());
    if (
      protocolos.length !== 2 ||
      protocolos[0] !== SUBPROTOCOLO ||
      !TICKET.test(protocolos[1] ?? "")
    ) {
      negarla(400);
      return;
    }
    const id = o.idDeSesion(req);
    // Nunca cuenta como actividad: la abre el SharedWorker solo (también al reconectar), con un ticket,
    // y un WebSocket del navegador no puede poner cabeceras.
    const sesion = o.sesiones.de(id, { actividad: false });
    if (sesion === null || id === null) {
      negarla(401);
      return;
    }
    vista = { id, quien: sesion.quien };
    const sub = sesion.quien.sub;
    if ((porPersona.get(sub)?.size ?? 0) + (enCurso.get(sub) ?? 0) >= maxPorPersona) {
      negarla(429);
      return;
    }
    // El sitio se reserva aquí, sin esperar: dos subidas a la vez no pasan las dos del tope.
    enCurso.set(sub, (enCurso.get(sub) ?? 0) + 1);
    let liberado = false;
    const liberar = () => {
      if (liberado) return;
      liberado = true;
      const n = (enCurso.get(sub) ?? 1) - 1;
      if (n <= 0) enCurso.delete(sub);
      else enCurso.set(sub, n);
    };
    const cabeceras: Record<string, string> = {
      Connection: "Upgrade",
      Upgrade: "websocket",
      Origin: origen,
    };
    for (const k of A_LA_SUBIDA) {
      const v = req.headers[k];
      if (typeof v === "string") cabeceras[k] = v;
    }
    const arriba = pedir({ ...alDemonio(o.demonio, "/ws"), method: "GET", headers: cabeceras });
    dicho = SIN_RESPUESTA;
    aMedias.add(arriba);
    arriba.once("close", () => {
      aMedias.delete(arriba);
    });
    let resuelta = false;
    arriba.on("timeout", () => {
      arriba.destroy(new Error("sin respuesta"));
    });
    arriba.on("error", (e) => {
      liberar();
      if (resuelta) return;
      // El navegador se fue mientras se esperaba al demonio (por eso se cortó): no se manda nada.
      if (socket.destroyed) {
        rechazada(null);
        return;
      }
      if (cerrando) {
        negarla(503);
        return;
      }
      console.error(`servidor: /ws del demonio: ${e.name}`);
      negarla(502);
    });
    socket.once("close", () => {
      liberar();
      if (!resuelta) arriba.destroy();
    });
    // Una negativa del demonio (un ticket que no vale, un origen que no está en su lista…): su estado si
    // es 401 o 403 (el editor sabe qué hacer con ellos), si no 502; nunca su cuerpo.
    arriba.on("response", (r) => {
      resuelta = true;
      dicho = dichoDemonio(r.headers);
      aMedias.delete(arriba);
      liberar();
      r.resume();
      // Para quien opera el servidor: solo el estado.
      console.error(`servidor: /ws del demonio: ${String(r.statusCode)}`);
      // Si el navegador se fue mientras el demonio contestaba, esto no se ve aquí (el socket de la
      // subida no se lee antes de la tubería: sus primeras tramas son del demonio), y el registro dice
      // la negativa del demonio con su estado, aunque ya no llegue a nadie.
      negarla(r.statusCode === 401 || r.statusCode === 403 ? r.statusCode : 502);
    });
    arriba.on("upgrade", (r, otro, cabezaArriba) => {
      resuelta = true;
      dicho = dichoDemonio(r.headers);
      aMedias.delete(arriba);
      liberar();
      if (socket.destroyed) {
        otro.destroy();
        rechazada(null);
        return;
      }
      // La sesión se miró antes de preguntar al demonio; si acabó mientras (salir en otra pestaña, o
      // caducó), su aviso llegó sin nadie que lo oyera: se mira otra vez, y sin ella no hay tubería.
      if (o.sesiones.de(id, { actividad: false }) === null) {
        otro.destroy();
        negarla(401);
        return;
      }
      otro.setTimeout(0);
      const suyos = porPersona.get(sub) ?? new Set<Duplex>();
      suyos.add(socket);
      porPersona.set(sub, suyos);
      let cortado = false;
      const cortar = (codigo: number) => {
        if (cortado) return;
        cortado = true;
        otro.unpipe(socket);
        if (socket.writable) {
          socket.end(tramaDeCierre(codigo));
          setTimeout(() => {
            socket.destroy();
          }, plazoCierre).unref();
        } else socket.destroy();
        otro.destroy();
      };
      const entrada = { cortar };
      todos.add(entrada);
      const dejar = o.sesiones.alTerminar((acabada) => {
        if (acabada === id) cortar(CIERRE_SESION);
      });
      const abierta = Date.now();
      const quien = sesion.quien;
      const deLaConexion = dicho;
      socket.once("close", () => {
        o.registro?.anotar({
          evento: "edicion_conexion",
          fase: "cerrada",
          duracionMs: Date.now() - abierta,
          req,
          sesion: id,
          quien,
          resultado: "ok",
          demonio: deLaConexion,
        });
        dejar();
        todos.delete(entrada);
        suyos.delete(socket);
        if (suyos.size === 0) porPersona.delete(sub);
        otro.destroy();
      });
      otro.on("error", () => {
        cortar(CIERRE_DEMONIO);
      });
      socket.on("error", () => {
        otro.destroy();
      });
      otro.once("close", () => {
        if (!cortado) socket.destroy();
      });
      let respuesta =
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n";
      for (const k of DE_LA_SUBIDA) {
        const v = r.headers[k];
        if (typeof v === "string") respuesta += `${k}: ${v}\r\n`;
      }
      socket.write(`${respuesta}\r\n`);
      o.registro?.anotar({
        evento: "edicion_conexion",
        fase: "abierta",
        req,
        sesion: id,
        quien,
        resultado: "ok",
        estado: 101,
        demonio: deLaConexion,
      });
      if (cabezaArriba.length > 0) socket.write(cabezaArriba);
      // Del navegador al demonio, con el tope de bytes de la persona; del demonio al navegador, tal cual.
      const delNavegador = (t: Buffer) => {
        if (cortado) return;
        if (!cubosBytes.de(sub).tomar(t.length)) {
          cortar(CIERRE_TOPE);
          return;
        }
        if (!otro.write(t)) {
          socket.pause();
          otro.once("drain", () => socket.resume());
        }
      };
      if (cabeza.length > 0) delNavegador(cabeza);
      socket.on("data", delNavegador);
      otro.pipe(socket);
    });
    arriba.end();
  };

  return {
    ticket,
    subida,
    get abiertas() {
      return todos.size;
    },
    cerrarTodo() {
      cerrando = true;
      for (const a of [...aMedias]) a.destroy(new Error("el servidor para"));
      for (const t of [...todos]) t.cortar(1001);
    },
  };
}
