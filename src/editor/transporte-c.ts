// SPDX-License-Identifier: GPL-3.0-or-later
// El transporte C de MAE (ADR-099, enmienda 1; MAE 0.14.151) en el SharedWorker: la conexión del
// proveedor sobre el WebSocket del demonio, sin puente (ADR-0004, enmienda del 2026-11-14).
//
// Cada conexión: un ticket de la fuente (FuenteDeTicket) y el WebSocket con los subprotocolos
// ["mae.v1", "mae.ticket.<ticket>"]. El ticket sale:
// - del servidor (ticketsDelServidor; ADR-0005, enmienda del 2026-11-21): POST /_/ws/ticket con la
//   cookie de la sesión; el token de la persona no llega nunca al navegador;
// - o, en desarrollo, de un token del servidor de Vite (ticketsConToken): POST /ws/ticket con
//   «Authorization: Bearer».
// La primera trama es session/hello: el principal (la huella de la identidad, el mismo que da kb/join) y
// los límites de la sesión. Lo de la sesión se queda aquí: session/renew_needed se contesta con
// session/renew y lo que dé la fuente (un ticket nuevo del servidor, o un token nuevo); el resto del
// sobre pasa tal cual al proveedor. Un mensaje que no cabe en una trama (limits.max_frame_bytes) no sale:
// falla esa petición (TramaDemasiadoGrande), no el socket.
//
// Los tokens y los tickets no salen de aquí: ni en una URL, ni en un registro, ni a las pestañas (el
// ticket va en el subprotocolo, que es donde lo pide MAE; nunca en la consulta).
import { rpcErrorKind, rpcRequest } from "./rpc.ts";
import {
  CerradaAntesDelSaludo,
  comprobarTrama,
  conexionWebSocket,
  SesionRechazada,
  TicketThrottled,
  type WebSocketMinimo,
} from "./conexion.ts";
import type { Conexion, LimitesSesion } from "./proveedor.ts";
import { esIdentificadorMae } from "../comun/ids.ts";

type Mensaje = Record<string, unknown>;

/** El protocolo que se habla (B2): el único que se ofrece, y el que tiene que elegir el demonio. */
export const PROTOCOLO_C = "mae.v1";
const PREFIJO_TICKET = "mae.ticket.";

/** De dónde sale un token para la identidad de esta sesión. */
export interface FuenteDeToken {
  /** Un token nuevo. No se guarda: uno por conexión y otro por cada renovación. */
  token(): Promise<string>;
}

/**
 * De dónde salen los tickets de /ws y con qué se renueva la sesión. Cada ticket, de un solo uso: uno
 * por conexión y otro por renovación.
 */
/** El servidor dijo 401 al pedir un ticket: no hay sesión (o ya no vale). */
export class SinSesionDelServidor extends Error {
  override readonly name = "SinSesionDelServidor";
}

/**
 * `f`, avisando con `alAcabar` cada vez que un ticket dice que la sesión ya no está: un 401 del
 * servidor (SinSesionDelServidor) o una negativa terminal (SesionRechazada). Para olvidar la clave
 * para editar (llavero.ts): «un 401 en una petición» (ADR-0017, enmienda del 2026-11-21).
 */
export function avisandoAlAcabar(f: FuenteDeTicket, alAcabar: () => void): FuenteDeTicket {
  const mirar = <T>(p: Promise<T>): Promise<T> =>
    p.catch((e: unknown) => {
      if (e instanceof SinSesionDelServidor || e instanceof SesionRechazada) alAcabar();
      throw e;
    });
  return { ticket: () => mirar(f.ticket()), renovacion: () => mirar(f.renovacion()) };
}

export interface FuenteDeTicket {
  ticket(): Promise<string>;
  /** Los params de session/renew: un ticket nuevo (MAE, renovar con ticket) o un token nuevo. */
  renovacion(): Promise<{ ticket: string } | { token: string }>;
}

/** La ruta de /ws en el servidor (src/servicio/bff/ws.ts): exacta, sin consulta. */
export const RUTA_WS_SERVIDOR = "/ws";
/** La ruta del ticket en el servidor (src/servicio/bff/ws.ts). */
export const RUTA_TICKET_SERVIDOR = "/_/ws/ticket";

/** Sin sesión en el servidor (o su token ya no vale): lo que se dice a quien edita. */
export const MENSAJE_SIN_SESION = "No has entrado. Entra para conectar.";

/** Lo que se usa de fetch (en Node, las pruebas ponen el suyo). */
export type PedirHttp = (
  url: string,
  init: {
    method: "POST";
    headers?: Record<string, string>;
    cache?: "no-store";
    credentials?: "omit" | "same-origin";
    redirect?: "error";
  },
) => Promise<{ status: number; text(): Promise<string> }>;

/** Un JWT: tres trozos base64url (sin mirar más: lo valida el demonio). */
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
/** Un ticket (B1: 43 caracteres base64url; se acepta algo de margen, nunca otros caracteres). */
const TICKET = /^[A-Za-z0-9_-]{16,256}$/;

/**
 * La fuente de tokens del entorno de desarrollo: el servidor de Vite, del mismo origen que la página
 * (desarrollo/pasarela-c.ts), con un POST (así el navegador manda Origin, que el servidor comprueba).
 * `base`: el origen (en el SharedWorker, el suyo).
 */
export function fuenteDeTokenDesarrollo(
  editor: string,
  base: string,
  pedir: PedirHttp = (u, i) => fetch(u, i),
): FuenteDeToken {
  const url = new URL(`/__desarrollo/token?editor=${encodeURIComponent(editor)}`, base).href;
  return {
    async token() {
      const r = await pedir(url, {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
      });
      // Lo que diga el cuerpo no va al error: podría ser cualquier cosa.
      if (r.status !== 200) {
        throw new Error(`el servidor de desarrollo no dio un token (${String(r.status)})`);
      }
      const t = (await r.text()).trim();
      if (!JWT.test(t)) throw new Error("el servidor de desarrollo no dio un JWT");
      return t;
    },
  };
}

/** La URL de /ws/ticket que va con la de /ws: la misma, por HTTP(S), con «/ticket» en la ruta. */
export function urlTicket(urlWs: string): string {
  const u = new URL(urlWs);
  if (u.protocol !== "ws:" && u.protocol !== "wss:") {
    throw new Error(`la URL de C no es ws: ni wss: (${u.protocol})`);
  }
  u.protocol = u.protocol === "wss:" ? "https:" : "http:";
  u.pathname = `${u.pathname.replace(/\/$/, "")}/ticket`;
  return u.href;
}

/**
 * Los tickets del servidor (POST /_/ws/ticket en `origen`); se renueva con un ticket nuevo. Los pide el
 * SharedWorker solo (conectar, reconectar, renovar): van marcados de fondo y no cuentan como actividad
 * de la sesión.
 */
export function ticketsDelServidor(
  origen: string,
  pedir: PedirHttp = (u, i) => fetch(u, i),
): FuenteDeTicket {
  const url = new URL(RUTA_TICKET_SERVIDOR, origen).href;
  const ticket = () => pedirTicket(url, null, pedir, { "X-Mae-Web-Fondo": "1" });
  return { ticket, renovacion: async () => ({ ticket: await ticket() }) };
}

/**
 * Los tickets de /ws/ticket (`urlDelTicket`, en el mismo origen: urlTicket) con un token de `fuente`
 * cada vez (en desarrollo, el servidor de Vite); se renueva con un token nuevo.
 */
export function ticketsConToken(
  fuente: FuenteDeToken,
  urlDelTicket: string,
  pedir: PedirHttp = (u, i) => fetch(u, i),
): FuenteDeTicket {
  return {
    ticket: async () => pedirTicket(urlDelTicket, await fuente.token(), pedir),
    renovacion: async () => ({ token: await fuente.token() }),
  };
}

export interface SaludoC {
  principal: string;
  /** El plazo de la autorización (auth_deadline), en milisegundos desde 1970. */
  plazo: number;
  limites: LimitesSesion;
  /**
   * Si el demonio niega las operaciones de contenido sin firma en esta conexión (content_ops.signed:
   * "required"; c-script-v4). Cualquier otra cosa, o sin el campo (un demonio que no lo dice): false,
   * y se firma según la configuración del servidor.
   */
  firmaRequerida: boolean;
}

const natural = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** session/hello (B2), si `m` lo es y bien formado; si no, nada. */
export function leerSaludo(m: Mensaje): SaludoC | undefined {
  if (m["method"] !== "session/hello" || "id" in m) return undefined;
  const p = m["params"] as Record<string, unknown> | null | undefined;
  if (typeof p !== "object" || p === null) return undefined;
  const limites = p["limits"] as Record<string, unknown> | null | undefined;
  const { principal, auth_deadline: plazo } = p;
  if (p["protocol"] !== PROTOCOLO_C || typeof principal !== "string" || principal === "") {
    return undefined;
  }
  const ms = typeof plazo === "string" ? Date.parse(plazo) : NaN;
  if (!Number.isFinite(ms) || typeof limites !== "object" || limites === null) return undefined;
  const { max_frame_bytes: trama, max_open_docs: docs } = limites;
  if (!natural(trama) || trama === 0 || !natural(docs)) return undefined;
  const ops = p["content_ops"] as Record<string, unknown> | null | undefined;
  const firmaRequerida = typeof ops === "object" && ops !== null && ops["signed"] === "required";
  return {
    principal,
    plazo: ms,
    limites: { maxBytesTrama: trama, maxDocs: docs },
    firmaRequerida,
  };
}

export interface OpcionesC {
  /** La URL de /ws (ws: o wss:). */
  url: string;
  tickets: FuenteDeTicket;
  crearWebSocket?: (url: string, protocolos: string[]) => WebSocketMinimo;
  /** Cuánto se espera a session/hello tras abrir, en milisegundos (15 s si no). */
  plazoSaludoMs?: number;
}

/** Una Conexion de C, con lo que dijo session/hello y el plazo de ahora (cambia al renovar). */
export interface ConexionC extends Conexion {
  readonly principal: string;
  readonly limites: LimitesSesion;
  /** El plazo de la autorización de ahora, en milisegundos desde 1970. */
  readonly plazo: number;
}

/**
 * Las negativas de /ws/ticket (y de session/renew) que no se arreglan reconectando, con lo que se dice
 * a quien edita. Con un token del proveedor (ADR-099 enmienda 2 de MAE): sin vincular a una clave
 * (identity_not_bound), fuera del grupo (group_required); y antes de esa enmienda (0.14.153), un
 * demonio que solo admite sus propios tokens en /ws (issuer_not_supported, B6).
 */
export const NEGATIVAS_TERMINALES: Readonly<Record<string, string>> = {
  identity_not_bound:
    "Tu cuenta no está vinculada a una clave de MAE: vincúlala para poder editar.",
  group_required: "Tu cuenta no está en el grupo que da acceso a MAE.",
  issuer_not_supported:
    "Este demonio de MAE todavía no admite entrar con la cuenta del proveedor para editar.",
};

/**
 * El ticket de `url`, o un error que no lleva ni el token ni el ticket. Con `token`, al demonio con
 * «Authorization: Bearer» y sin cookies; sin él, al servidor, con la cookie de la sesión y la cabecera
 * propia (X-Mae-Web: 1, que obliga a la comprobación previa de CORS desde otro origen).
 */
async function pedirTicket(
  url: string,
  token: string | null,
  pedir: PedirHttp,
  deMas: Record<string, string> = {},
): Promise<string> {
  const r = await pedir(url, {
    method: "POST",
    headers: token === null ? { "X-Mae-Web": "1", ...deMas } : { Authorization: `Bearer ${token}` },
    cache: "no-store",
    credentials: token === null ? "same-origin" : "omit",
    redirect: "error",
  });
  const cuerpo = await r.text();
  let v: unknown;
  try {
    v = JSON.parse(cuerpo);
  } catch {
    v = undefined;
  }
  const o = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  if (r.status !== 200) {
    // El cliente decide por kind (el guion de tramas); error, si no lo hay. Nada más del cuerpo.
    const tipo = typeof o["kind"] === "string" ? o["kind"] : o["error"];
    const que = typeof tipo === "string" && esIdentificadorMae(tipo) ? ` ${tipo}` : "";
    // Solo las propias: «constructor» o «toString» pasan la forma, pero no son una negativa.
    const terminal =
      typeof tipo === "string" && Object.hasOwn(NEGATIVAS_TERMINALES, tipo)
        ? NEGATIVAS_TERMINALES[tipo]
        : undefined;
    if (terminal !== undefined && (r.status === 401 || r.status === 403)) {
      throw new SesionRechazada(
        tipo as string,
        `${terminal} (/ws/ticket: ${String(r.status)}${que})`,
      );
    }
    // Del servidor, un 401 es que no hay sesión (o su token ya no vale): se reconecta, y entrará.
    if (token === null && r.status === 401) throw new SinSesionDelServidor(MENSAJE_SIN_SESION);
    // Demasiados tickets de esta persona en poco tiempo: el servidor está, y pide esperar (#28).
    if (r.status === 429) throw new TicketThrottled(`/ws/ticket: 429${que}`);
    throw new Error(`/ws/ticket: ${String(r.status)}${que}`);
  }
  const ticket = o["ticket"];
  if (typeof ticket !== "string" || !TICKET.test(ticket)) {
    throw new Error("/ws/ticket no dio un ticket");
  }
  return ticket;
}

/**
 * Abre una sesión de C: token, ticket, WebSocket y session/hello. Resuelve con la conexión cuando ha
 * llegado el saludo; rechaza (y cierra) si algo falla antes.
 */
export async function conexionC(op: OpcionesC): Promise<ConexionC> {
  const crear = op.crearWebSocket ?? ((u, p) => new WebSocket(u, p));
  const ticket = await op.tickets.ticket();
  let ws: WebSocketMinimo | undefined;
  const base = await conexionWebSocket(
    () => (ws = crear(op.url, [PROTOCOLO_C, `${PREFIJO_TICKET}${ticket}`])),
  );
  const socket = ws as unknown as WebSocketMinimo;
  if (socket.protocol !== PROTOCOLO_C) {
    base.cerrar();
    throw new Error(`el demonio no eligió ${PROTOCOLO_C}`);
  }

  return new Promise((resolver, rechazar) => {
    const oyentes: ((m: Mensaje) => void)[] = [];
    const cola: Mensaje[] = [];
    let saludo: SaludoC | undefined;
    let plazoActual = 0;
    let renovaciones = 0;
    const pendientes = new Set<string>();

    const plazoSaludo = setTimeout(() => {
      rechazar(new Error("session/hello no llegó a tiempo"));
      base.cerrar();
    }, op.plazoSaludoMs ?? 15_000);

    const conexion = (s: SaludoC): ConexionC => ({
      principal: s.principal,
      limites: s.limites,
      firmaRequerida: s.firmaRequerida,
      get plazo() {
        return plazoActual;
      },
      enviar(m) {
        const texto = JSON.stringify(m);
        comprobarTrama(texto, s.limites.maxBytesTrama);
        if (socket.readyState === 1) socket.send(texto);
      },
      alRecibir(o) {
        oyentes.push(o);
        // Lo que llegó antes de que hubiera quién lo leyera, en orden.
        for (const m of cola.splice(0)) for (const x of oyentes) x(m);
      },
      alCerrar(o) {
        base.alCerrar(o);
      },
      cerrar() {
        base.cerrar();
      },
    });

    const renovar = async () => {
      let params: { ticket: string } | { token: string };
      try {
        params = await op.tickets.renovacion();
      } catch (e) {
        // Sin ticket o token no hay renovación: el demonio cierra al vencer el plazo (4401), y el
        // proveedor reconecta con uno nuevo.
        console.warn(`C: no se pudo renovar: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      const id = `r-${String(++renovaciones)}`;
      pendientes.add(id);
      if (socket.readyState === 1) {
        socket.send(JSON.stringify(rpcRequest("session/renew", params, id)));
      }
    };

    base.alCerrar((motivo, codigo) => {
      clearTimeout(plazoSaludo);
      if (!saludo) rechazar(new CerradaAntesDelSaludo(motivo, codigo));
    });
    base.alRecibir((m) => {
      if (!saludo) {
        const s = leerSaludo(m);
        clearTimeout(plazoSaludo);
        if (!s) {
          rechazar(new Error("la primera trama no es un session/hello válido"));
          base.cerrar();
          return;
        }
        saludo = s;
        plazoActual = s.plazo;
        resolver(conexion(s));
        return;
      }
      if (m["method"] === "session/renew_needed") {
        void renovar();
        return;
      }
      const id = m["id"];
      if (typeof id === "string" && pendientes.delete(id)) {
        const r = m["result"] as { auth_deadline?: unknown } | null | undefined;
        const ms = typeof r?.auth_deadline === "string" ? Date.parse(r.auth_deadline) : NaN;
        if (Number.isFinite(ms)) plazoActual = ms;
        else {
          // El tipo (data.kind) y el código; el token no está en la respuesta, pero tampoco se copia.
          const e = m["error"] as { code?: unknown } | null | undefined;
          const kind = rpcErrorKind(e);
          // A la consola, solo con la forma de un kind (sin saltos de línea ni un texto sin fin).
          const tipo = kind === undefined ? "" : ` ${kind}`;
          const codigo = typeof e?.code === "number" ? String(e.code) : "?";
          console.warn(`C: session/renew rechazado (${codigo}${tipo})`);
          // Una negativa que no se arregla renovando (desvinculada, fuera del grupo): se cierra ya,
          // y al reconectar /ws/ticket la dice (SesionRechazada), y el proveedor termina.
          if (kind !== undefined && Object.hasOwn(NEGATIVAS_TERMINALES, kind)) {
            base.cerrar();
          }
        }
        return;
      }
      if (oyentes.length === 0) cola.push(m);
      else for (const o of oyentes) o(m);
    });
  });
}
