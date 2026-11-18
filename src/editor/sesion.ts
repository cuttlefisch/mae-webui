// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión OIDC entre las pestañas y el SharedWorker (ADR-0004, enmienda del 2026-11-15): lo que se
// dicen por el mismo puerto que el editor (mensajes «sesion/…», aparte de los de mensajes.ts), el
// lado del SharedWorker (ControlSesion, dueño de la SesionOidc de oidc.ts) y el de la pestaña
// (ClienteSesion, que abre la ventana para entrar y lleva la vuelta al SharedWorker).
//
// Los tokens no salen del SharedWorker: a las pestañas solo llega el estado de la sesión, quién es, y
// lo que dice MAE (kb/query.my_kbs). Lo que va de la pestaña al SharedWorker es la vuelta de la
// autorización (el código, que sin el verificador PKCE no sirve, y el state).
import type { Estado, SesionOidc } from "./oidc.ts";
import type { PedirHttp } from "./transporte-c.ts";

/** Una KB de kb/query.my_kbs (MAE 0.14.152). */
export interface KbDeLaLista {
  kb_id: string;
  title: string | null;
  role: string;
  encryption: string;
}

export type ASesion =
  | { t: "sesion/hola" }
  | { t: "sesion/entrar" }
  | { t: "sesion/vuelta"; code?: string; state?: string; error?: string }
  | { t: "sesion/salir" }
  | { t: "sesion/mis-kbs" };

export type DeSesion =
  | { t: "sesion/estado"; estado: Estado }
  | { t: "sesion/autorizar"; url: string }
  | { t: "sesion/salida"; url?: string }
  | { t: "sesion/mis-kbs"; kbs: KbDeLaLista[] }
  | { t: "sesion/error"; que: "entrar" | "vuelta" | "salir" | "mis-kbs"; mensaje: string };

/** Lo que se usa de un MessagePort (las pruebas ponen el suyo). */
export interface PuertoSesion {
  postMessage(m: unknown): void;
  addEventListener(tipo: "message", f: (e: MessageEvent) => void): void;
}

/** La ruta de kb/query.* en el mismo origen (desarrollo/pasarela-c.ts; en producción, el proxy). */
export const RUTA_CONSULTA = "/mae/kb/query";

const texto = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= 4096 ? v : undefined;

/**
 * Una llamada kb/query.* al escucha HTTPS del demonio, por el mismo origen, con el token de quien
 * pregunta. El error no lleva el cuerpo: el estado, y el código y el tipo de MAE si los hay.
 */
export async function consultarKb(
  url: string,
  token: string,
  metodo: string,
  params: Record<string, unknown>,
  pedir: PedirConsulta = (u, i) => fetch(u, i),
): Promise<unknown> {
  const r = await pedir(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: metodo, params }),
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
  });
  let v: unknown;
  try {
    v = JSON.parse(await r.text());
  } catch {
    v = undefined;
  }
  const o = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  if (r.status !== 200) {
    // El tipo de MAE (kind: group_required, identity_not_bound…) si lo hay; si no, error (un 401
    // invalid_token no lleva kind). Como /ws/ticket (transporte-c.ts). Nada más del cuerpo.
    const e = typeof o["kind"] === "string" ? o["kind"] : o["error"];
    const codigo = typeof e === "string" && /^[a-z_]{1,64}$/.test(e) ? ` ${e}` : "";
    throw new Error(`${metodo}: ${String(r.status)}${codigo}`);
  }
  const error = o["error"] as { code?: unknown; data?: { kind?: unknown } } | undefined;
  if (error !== undefined) {
    // data.kind, con la misma guarda que el código del escucha: solo un identificador, nunca texto
    // libre de la respuesta (llega a la pestaña como mensaje).
    const k = error.data?.kind;
    const tipo = typeof k === "string" && /^[a-z_]{1,64}$/.test(k) ? ` ${k}` : "";
    throw new Error(
      `${metodo}: ${typeof error.code === "number" ? String(error.code) : "?"}${tipo}`,
    );
  }
  return o["result"];
}

export type PedirConsulta = (
  url: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    cache: "no-store";
    credentials: "omit";
    redirect: "error";
  },
) => ReturnType<PedirHttp>;

/** Las KB de kb/query.my_kbs, con la forma de MAE; si no la tiene, un error. */
export function leerMisKbs(r: unknown): KbDeLaLista[] {
  const kbs = (r as { kbs?: unknown } | null | undefined)?.kbs;
  if (!Array.isArray(kbs)) throw new Error("kb/query.my_kbs no dio una lista");
  return kbs.map((k: unknown) => {
    const o = k as Record<string, unknown> | null;
    if (
      typeof o?.["kb_id"] !== "string" ||
      !(typeof o["title"] === "string" || o["title"] === null) ||
      typeof o["role"] !== "string" ||
      typeof o["encryption"] !== "string"
    ) {
      throw new Error("kb/query.my_kbs dio una KB sin su forma");
    }
    return { kb_id: o["kb_id"], title: o["title"], role: o["role"], encryption: o["encryption"] };
  });
}

/** El lado del SharedWorker: atiende los mensajes «sesion/…» de cada pestaña. */
export class ControlSesion {
  private readonly sesion: SesionOidc;
  private readonly urlConsulta: string;
  private readonly pedir: PedirConsulta | undefined;
  private readonly puertos = new Set<PuertoSesion>();

  constructor(sesion: SesionOidc, origen: string, pedir?: PedirConsulta) {
    this.sesion = sesion;
    this.urlConsulta = new URL(RUTA_CONSULTA, origen).href;
    this.pedir = pedir;
    sesion.alCambiar((estado) => {
      for (const p of this.puertos) this.enviar(p, { t: "sesion/estado", estado });
    });
  }

  conectar(p: PuertoSesion): void {
    p.addEventListener("message", (e) => {
      const m = e.data as { t?: unknown } | null;
      if (typeof m?.t !== "string") return;
      if (m.t === "adios") {
        this.puertos.delete(p);
        return;
      }
      if (!m.t.startsWith("sesion/")) return;
      void this.atender(p, m as ASesion);
    });
  }

  private enviar(p: PuertoSesion, m: DeSesion): void {
    try {
      p.postMessage(m);
    } catch (e) {
      console.error("no se pudo mandar a una pestaña:", e);
    }
  }

  private async atender(p: PuertoSesion, m: ASesion): Promise<void> {
    const que = m.t.slice("sesion/".length) as "hola" | "entrar" | "vuelta" | "salir" | "mis-kbs";
    try {
      switch (m.t) {
        case "sesion/hola":
          this.puertos.add(p);
          this.enviar(p, { t: "sesion/estado", estado: this.sesion.estado });
          return;
        case "sesion/entrar":
          this.enviar(p, { t: "sesion/autorizar", url: await this.sesion.iniciar() });
          return;
        case "sesion/vuelta": {
          // Solo lo que se espera, y como texto.
          const code = texto(m.code);
          const state = texto(m.state);
          const error = texto(m.error);
          await this.sesion.completar({
            ...(code === undefined ? {} : { code }),
            ...(state === undefined ? {} : { state }),
            ...(error === undefined ? {} : { error }),
          });
          return;
        }
        case "sesion/salir": {
          const url = await this.sesion.salir();
          this.enviar(p, { t: "sesion/salida", ...(url === undefined ? {} : { url }) });
          return;
        }
        case "sesion/mis-kbs": {
          const token = await this.sesion.token();
          const r = await consultarKb(this.urlConsulta, token, "kb/query.my_kbs", {}, this.pedir);
          this.enviar(p, { t: "sesion/mis-kbs", kbs: leerMisKbs(r) });
          return;
        }
      }
    } catch (e) {
      if (que === "hola") return;
      this.enviar(p, {
        t: "sesion/error",
        que,
        mensaje: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

/** El mensaje de vuelta.html a la página que abrió la ventana. */
export const TIPO_VUELTA = "mae-web-oidc-vuelta";
/** El canal por el que llega si la ventana perdió a quien la abrió (Cross-Origin-Opener-Policy). */
export const CANAL_VUELTA = "mae-web-oidc-vuelta";

/** El lado de la pestaña. */
export class ClienteSesion {
  private readonly puerto: PuertoSesion;
  private ventana: Window | null = null;
  estado: Estado | undefined;
  alEstado: (e: Estado) => void = () => undefined;
  alError: (que: string, mensaje: string) => void = () => undefined;
  /** El proveedor cerró su sesión (la ventana de salida volvió). */
  alSalida: () => void = () => undefined;
  private esperandoKbs: { ok: (k: KbDeLaLista[]) => void; mal: (e: Error) => void }[] = [];

  constructor(puerto: PuertoSesion) {
    this.puerto = puerto;
    puerto.addEventListener("message", (e) => {
      this.recibir(e.data as DeSesion);
    });
    // La vuelta, de la ventana que abrió esta página (o por el canal, si la perdió).
    addEventListener("message", (e: MessageEvent) => {
      if (e.origin !== location.origin || this.ventana === null || e.source !== this.ventana)
        return;
      this.vuelta(e.data);
    });
    if (typeof BroadcastChannel !== "undefined") {
      new BroadcastChannel(CANAL_VUELTA).onmessage = (e: MessageEvent) => {
        if (this.ventana !== null) this.vuelta(e.data);
      };
    }
    puerto.postMessage({ t: "sesion/hola" } satisfies ASesion);
  }

  private vuelta(d: unknown): void {
    const o = d as Record<string, unknown> | null;
    if (o?.["t"] !== TIPO_VUELTA) return;
    // La vuelta de la salida: la sesión del proveedor está cerrada.
    if (o["salida"] === "1") {
      this.ventana = null;
      this.alSalida();
      return;
    }
    const m: ASesion = { t: "sesion/vuelta" };
    for (const k of ["code", "state", "error"] as const) {
      const v = texto(o[k]);
      if (v !== undefined) m[k] = v;
    }
    this.ventana = null;
    this.puerto.postMessage(m);
  }

  private recibir(m: DeSesion): void {
    switch (m.t) {
      case "sesion/estado":
        this.estado = m.estado;
        this.alEstado(m.estado);
        return;
      case "sesion/autorizar":
        if (this.ventana && !this.ventana.closed) this.ventana.location.href = m.url;
        return;
      case "sesion/salida":
        if (this.ventana && !this.ventana.closed) {
          if (m.url !== undefined) this.ventana.location.href = m.url;
          else this.ventana.close();
        }
        return;
      case "sesion/mis-kbs":
        for (const w of this.esperandoKbs.splice(0)) w.ok(m.kbs);
        return;
      case "sesion/error":
        if (m.que === "mis-kbs") {
          for (const w of this.esperandoKbs.splice(0)) w.mal(new Error(m.mensaje));
        } else {
          this.alError(m.que, m.mensaje);
        }
        return;
    }
  }

  /** Abre la ventana para entrar (desde un clic: si no, el navegador la bloquea). */
  entrar(): void {
    this.ventana = open("about:blank", "mae-web-entrar", "popup,width=520,height=760");
    if (this.ventana === null) {
      this.alError("entrar", "el navegador no dejó abrir la ventana para entrar");
      return;
    }
    this.puerto.postMessage({ t: "sesion/entrar" } satisfies ASesion);
  }

  /** Sale: el SharedWorker olvida los tokens y revoca la renovación; la ventana cierra la del proveedor. */
  salir(): void {
    this.ventana = open("about:blank", "mae-web-salir", "popup,width=520,height=520");
    this.puerto.postMessage({ t: "sesion/salir" } satisfies ASesion);
  }

  /** Las KB de quien entró (kb/query.my_kbs, con su token, en el SharedWorker). */
  misKbs(): Promise<KbDeLaLista[]> {
    return new Promise((ok, mal) => {
      this.esperandoKbs.push({ ok, mal });
      this.puerto.postMessage({ t: "sesion/mis-kbs" } satisfies ASesion);
    });
  }
}

/**
 * La barra de la sesión (indice.html y editor.html, solo con OIDC): el estado, Entrar y Salir; con
 * `conKbs`, también la lista de las KB de quien entró. Todo con textContent: nada se lee como marcado.
 *
 * Los botones, al final de la barra, y la barra, al final de la cabecera (estilos.css, #sesion): así
 * «Entrar» no se mueve cuando cambia un texto, ni el estado de la sesión, ni su aviso, ni el de la
 * conexión. Antes de la primera respuesta del SharedWorker el estado está vacío; si lo escribiera
 * delante del botón, lo correría justo cuando alguien va a pulsarlo, y el clic caería en la cabecera.
 */
export function montarSesion(
  donde: HTMLElement,
  cliente: ClienteSesion,
  op: { conKbs?: boolean } = {},
): void {
  const barra = document.createElement("div");
  barra.id = "sesion";
  const estado = document.createElement("span");
  estado.id = "sesion-estado";
  const entrar = document.createElement("button");
  entrar.id = "entrar";
  entrar.type = "button";
  entrar.textContent = "Entrar";
  const salir = document.createElement("button");
  salir.id = "salir";
  salir.type = "button";
  salir.textContent = "Salir";
  // Hasta que el SharedWorker diga que hay sesión: si no, «Salir» ocupa sitio detrás de «Entrar» y,
  // al ocultarse con la primera respuesta, lo corre.
  salir.hidden = true;
  const otraVez = document.createElement("button");
  otraVez.id = "mis-kbs-otra-vez";
  otraVez.type = "button";
  otraVez.textContent = "Actualizar mis KB";
  otraVez.hidden = true;
  const aviso = document.createElement("span");
  aviso.id = "sesion-aviso";
  barra.append(estado, " ", aviso, " ", ...(op.conKbs ? [otraVez, " "] : []), entrar, " ", salir);
  const lista = document.createElement("ul");
  lista.id = "mis-kbs";
  donde.append(barra);
  if (op.conKbs) donde.append(lista);

  const pintarKbs = async () => {
    try {
      const kbs = await cliente.misKbs();
      lista.dataset["estado"] = "lista";
      lista.dataset["veces"] = String(Number(lista.dataset["veces"] ?? "0") + 1);
      delete lista.dataset["error"];
      lista.replaceChildren(
        ...kbs.map((k) => {
          const li = document.createElement("li");
          li.dataset["kb"] = k.kb_id;
          li.dataset["rol"] = k.role;
          li.textContent = `${k.title ?? k.kb_id} (${k.role})`;
          return li;
        }),
      );
    } catch (e) {
      lista.dataset["estado"] = "error";
      lista.replaceChildren();
      lista.dataset["error"] = e instanceof Error ? e.message : String(e);
    }
  };

  let antes: string | undefined;
  cliente.alEstado = (e) => {
    // Las KB, al entrar (o al cambiar de persona), no con cada aviso.
    const ahora = e.estado === "dentro" ? `dentro:${e.quien?.sub ?? ""}` : e.estado;
    const nuevo = ahora !== antes;
    antes = ahora;
    barra.dataset["estado"] = e.estado;
    if (e.estado === "dentro") delete barra.dataset["proveedor"];
    estado.textContent =
      e.estado === "dentro"
        ? `dentro: ${e.quien?.nombre ?? e.quien?.usuario ?? e.quien?.sub ?? ""}`
        : e.estado;
    aviso.textContent = e.mensaje ?? "";
    entrar.hidden = e.estado === "dentro";
    salir.hidden = e.estado !== "dentro";
    otraVez.hidden = e.estado !== "dentro";
    if (op.conKbs && e.estado === "dentro" && nuevo) void pintarKbs();
    if (e.estado !== "dentro") {
      lista.replaceChildren();
      delete lista.dataset["estado"];
    }
  };
  cliente.alError = (_que, mensaje) => {
    aviso.textContent = mensaje;
  };
  cliente.alSalida = () => {
    barra.dataset["proveedor"] = "fuera";
  };
  entrar.addEventListener("click", () => {
    cliente.entrar();
  });
  salir.addEventListener("click", () => {
    cliente.salir();
  });
  otraVez.addEventListener("click", () => {
    void pintarKbs();
  });
}
