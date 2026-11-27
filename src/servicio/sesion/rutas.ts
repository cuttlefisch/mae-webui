// SPDX-License-Identifier: GPL-3.0-or-later
// Las rutas de la sesión, bajo /_/ (ADR-0005, enmiendas del 2026-11-21 y del 2026-11-27):
// - GET /_/entrar[?a=<ruta>]: empieza una entrada (la cookie de entrada, SameSite=Lax porque la vuelta
//   llega del proveedor, de otro sitio) y lleva al proveedor. `a`, la página a la que se vuelve, si es
//   una de las nuestras (volverA), se guarda con la entrada.
// - GET /_/vuelta: la completa. Si hay sesión, su cookie (SameSite=Strict) y una página que lleva
//   adentro (a la página guardada con la entrada, o a la de inicio) con un refresco: una redirección
//   de aquí seguiría siendo de otro sitio (la navegación empezó en el proveedor) y el navegador no
//   mandaría una cookie Strict.
// - GET /_/: quién ha entrado, y el botón de salir.
// - POST /_/salir: con el Origin exacto, Sec-Fetch-Site (si lo manda el navegador) y el token
//   anti-CSRF de la sesión. Borra la sesión, revoca su renovación y lleva a salir del proveedor (con
//   un refresco, no una redirección: form-action).
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Registro } from "../bff/registro.ts";
import { escapar, NO_EXISTE, paginaPropia } from "../html.ts";
import { Lleno, type Sesiones } from "./sesiones.ts";

export const COOKIE_SESION = "__Host-mw-sesion";
export const COOKIE_ENTRADA = "__Host-mw-entrada";

/** El valor de la cookie `nombre`; null si no está o si está más de una vez (no se elige). */
export function cookie(req: IncomingMessage, nombre: string): string | null {
  const vistos: string[] = [];
  for (const parte of (req.headers.cookie ?? "").split(";")) {
    const i = parte.indexOf("=");
    if (i < 0) continue;
    if (parte.slice(0, i).trim() === nombre) vistos.push(parte.slice(i + 1).trim());
  }
  return vistos.length === 1 ? (vistos[0] ?? null) : null;
}

const atributos = "Path=/; Secure; HttpOnly";
export const ponerSesion = (id: string) => `${COOKIE_SESION}=${id}; ${atributos}; SameSite=Strict`;
const quitarSesion = `${COOKIE_SESION}=; ${atributos}; SameSite=Strict; Max-Age=0`;
const ponerEntrada = (id: string) =>
  `${COOKIE_ENTRADA}=${id}; ${atributos}; SameSite=Lax; Max-Age=600`;
const quitarEntrada = `${COOKIE_ENTRADA}=; ${atributos}; SameSite=Lax; Max-Age=0`;

export interface OpcionesRutasSesion {
  sesiones: Sesiones;
  /** El origen de este servidor, exacto (https://…): el único Origin que se admite en un POST. */
  origen: string;
  /** Adónde se va al entrar si no se pidió volver a ninguna página: una ruta propia. */
  inicio: string;
  /**
   * La página a la que se vuelve al entrar (/_/entrar?a=<ruta>), comprobada (bff/volver.ts): su forma
   * canónica, o null si no es una de las nuestras (entonces, a `inicio`). Sin esto, siempre a `inicio`.
   */
  volverA?: (a: string) => string | null;
  /** El registro de actividad (bff/registro.ts): entrada, entrada_fallida y salida. */
  registro?: Registro;
}

const BASE: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "private, no-store",
  Vary: "Cookie",
};
const CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
/** La de /_/: su formulario de salir envía aquí mismo. */
const CSP_CON_FORMULARIO =
  "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
/**
 * Y su Referrer-Policy: con no-referrer, el navegador manda «Origin: null» en el POST del formulario
 * (Fetch, «serializing a request origin»: fuera de CORS, la política del documento decide), y
 * delMismoOrigen lo rechaza siempre: no se podría salir. same-origin manda el origen de verdad a este
 * mismo origen, y nada a otros (lo vio pruebas/navegador/entorno/oidc-lector.spec.ts, 2026-11-23).
 */
export const REFERRER_CON_FORMULARIO = "same-origin";

const pagina = paginaPropia;

function enviar(
  res: ServerResponse,
  estado: number,
  cabeceras: Record<string, string | string[]>,
  cuerpo = "",
): void {
  const b = Buffer.from(cuerpo);
  res.writeHead(estado, {
    ...BASE,
    "Content-Security-Policy": CSP,
    ...(cuerpo === "" ? {} : { "Content-Type": "text/html; charset=utf-8" }),
    ...cabeceras,
    "Content-Length": String(b.length),
  });
  res.end(b);
}

/** El cuerpo de un formulario pequeño; null si pasa del tope o no es de formulario. */
async function formulario(req: IncomingMessage, max = 1024): Promise<URLSearchParams | null> {
  const tipo = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
  if (tipo !== "application/x-www-form-urlencoded") return null;
  let total = 0;
  const partes: Buffer[] = [];
  for await (const p of req as AsyncIterable<Buffer>) {
    total += p.length;
    if (total > max) return null;
    partes.push(p);
  }
  return new URLSearchParams(Buffer.concat(partes).toString("utf8"));
}

/** Si un POST viene de esta misma página: el Origin exacto y, si lo manda, Sec-Fetch-Site. */
export function delMismoOrigen(req: IncomingMessage, origen: string): boolean {
  const sitio = req.headers["sec-fetch-site"];
  if (sitio !== undefined && sitio !== "same-origin") return false;
  return req.headers.origin === origen;
}

/**
 * La página de entrar (/_/ sin sesión): qué cuenta se usa y qué va a pedir el proveedor, y el botón
 * que lleva a él (/_/entrar). Un enlace, no un formulario: empezar una entrada no cambia nada aquí.
 */
export const PAGINA_ENTRAR = pagina(
  "Entrar",
  "<p>Para leer y editar la documentación, entra con tu cuenta de producción (la misma de las " +
    "demás herramientas). Irás a su página de entrada, que te pedirá tu usuario, tu contraseña y tu " +
    "segundo factor, y volverás aquí.</p>" +
    '<p><a class="boton" href="/_/entrar">Entrar con tu cuenta de producción</a></p>',
);

/** Atiende /_/…; devuelve false si la ruta no es de la sesión. */
export async function atenderSesion(
  o: OpcionesRutasSesion,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const u = new URL(req.url ?? "/", "http://x");
  const ruta = u.pathname;
  const metodo = req.method ?? "GET";

  if (ruta === "/_/entrar" && metodo === "GET") {
    // Adónde se vuelve: solo de aquí, comprobado, y guardado con la entrada (nunca de la vuelta).
    const a = u.searchParams.get("a");
    const volver = a === null ? null : (o.volverA?.(a) ?? null);
    let empezada;
    try {
      empezada = await o.sesiones.empezar(volver ?? undefined);
    } catch (e) {
      if (!(e instanceof Lleno)) throw e;
      enviar(res, 503, { "Retry-After": "60" }, pagina("Prueba dentro de un momento", ""));
      return true;
    }
    const { id, url } = empezada;
    enviar(res, 302, { Location: url, "Set-Cookie": ponerEntrada(id) });
    return true;
  }

  if (ruta === "/_/vuelta" && metodo === "GET") {
    const vuelta: { code?: string; state?: string; error?: string } = {};
    for (const k of ["code", "state", "error"] as const) {
      const v = u.searchParams.get(k);
      if (v !== null) vuelta[k] = v;
    }
    const entrada = cookie(req, COOKIE_ENTRADA);
    const r =
      entrada === null
        ? { mensaje: "La entrada caducó. Vuelve a entrar.", motivo: "sin_entrada" as const }
        : await o.sesiones.completar(entrada, vuelta);
    if ("mensaje" in r) {
      o.registro?.anotar({
        evento: "entrada_fallida",
        req,
        // Solo si se sabe por un token comprobado (sin segundo factor): nunca por lo que diga la vuelta.
        quien: r.quien ?? null,
        motivo: r.motivo,
        resultado: "denegado",
        estado: 400,
      });
      enviar(
        res,
        400,
        { "Set-Cookie": quitarEntrada },
        pagina(
          "No se pudo entrar",
          `<p>${escapar(r.mensaje)}</p><p><a href="/_/entrar">Entrar</a></p>`,
        ),
      );
      return true;
    }
    o.registro?.anotar({
      evento: "entrada",
      req,
      sesion: r.id,
      quien: r.quien,
      resultado: "ok",
      estado: 200,
    });
    // Un refresco desde esta página: la navegación siguiente ya es de este sitio, y lleva la cookie.
    // A la página desde la que se fue a entrar (guardada con la entrada), o a la de inicio.
    const destino = r.volver ?? o.inicio;
    enviar(
      res,
      200,
      { "Set-Cookie": [ponerSesion(r.id), quitarEntrada] },
      pagina(
        "Dentro",
        `<p><a href="${escapar(destino)}">Seguir</a></p>`,
        `<meta http-equiv="refresh" content="0;url=${escapar(destino)}">`,
      ),
    );
    return true;
  }

  if (ruta === "/_/" && metodo === "GET") {
    const s = o.sesiones.de(cookie(req, COOKIE_SESION));
    // Sin sesión, una página propia antes del proveedor: con qué se entra y qué va a pedir. Así lo
    // primero que se ve no es el formulario del proveedor sin más.
    if (s === null) {
      enviar(res, 200, {}, PAGINA_ENTRAR);
      return true;
    }
    const nombre = s.quien.nombre ?? s.quien.usuario ?? s.quien.sub;
    enviar(
      res,
      200,
      {
        "Content-Security-Policy": CSP_CON_FORMULARIO,
        "Referrer-Policy": REFERRER_CON_FORMULARIO,
      },
      pagina(
        "Tu sesión",
        `<p>${escapar(nombre)}</p>` +
          // Adónde ir: el inicio (la portada de la KB, si se configuró MAE_WEB_INICIO), salvo que sea esta.
          (o.inicio === "/_/"
            ? ""
            : `<p><a href="${escapar(o.inicio)}">Ir a la documentación</a></p>`) +
          `<form method="post" action="/_/salir">` +
          `<input type="hidden" name="csrf" value="${escapar(s.csrf)}">` +
          `<button type="submit">Salir</button></form>`,
      ),
    );
    return true;
  }

  if (ruta === "/_/salir") {
    // Una salida que no se hace (sin sesión, sin el token anti-CSRF, de otro origen): al registro,
    // sin quién (lo que trae la petición no dice de quién es).
    const negada = (estado: number) => {
      o.registro?.anotar({ evento: "salida", req, resultado: "denegado", estado });
    };
    if (metodo !== "POST") {
      enviar(res, 405, { Allow: "POST" });
      negada(405);
      return true;
    }
    const id = cookie(req, COOKIE_SESION);
    const campos = delMismoOrigen(req, o.origen) ? await formulario(req) : null;
    const csrf = campos?.get("csrf") ?? "";
    if (campos === null || !o.sesiones.csrfValido(id, csrf) || id === null) {
      enviar(res, 403, {}, pagina("No permitido", ""));
      negada(403);
      return true;
    }
    const { quien, url: salida } = await o.sesiones.salir(id);
    o.registro?.anotar({
      evento: "salida",
      req,
      sesion: id,
      quien: quien ?? null,
      resultado: "ok",
      estado: 200,
    });
    // A salir del proveedor, con una página que se refresca y no con una redirección: Chromium aplica
    // form-action ('self', la de /_/) también a la redirección de un formulario, y la de otro origen
    // la corta (lo vio pruebas/navegador/entorno/oidc-lector.spec.ts, 2026-11-23). Un refresco no es
    // un envío de formulario.
    enviar(
      res,
      200,
      { "Set-Cookie": quitarSesion },
      salida === undefined
        ? pagina("Has salido", `<p><a href="/_/entrar">Entrar</a></p>`)
        : pagina(
            "Has salido",
            `<p><a href="${escapar(salida)}">Salir también del proveedor</a></p>`,
            `<meta http-equiv="refresh" content="0;url=${escapar(salida)}">`,
          ),
    );
    return true;
  }

  if (ruta.startsWith("/_/")) {
    enviar(res, 404, {}, NO_EXISTE);
    return true;
  }
  return false;
}
