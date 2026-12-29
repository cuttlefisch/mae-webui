// SPDX-License-Identifier: GPL-3.0-or-later
// Lo interno del servidor (docs/despliegue.org, «La salud y las métricas»): un segundo puerto, que el
// proxy no publica, para quien vigila producción. Tres rutas, solo GET y HEAD:
//
//   /salud/vivo    200 mientras el proceso atiende (la comprobación de salud de la imagen).
//   /salud/listo   200 si el demonio contesta su salud (/api/health, 200) a tiempo; si no, o al parar, 503.
//   /metricas      Las métricas, en el formato de texto de Prometheus (0.0.4).
//
// Nada de esto está en el puerto público: allí, estas rutas son del lector como cualquier otra.
// Lo que sale de aquí son cuentas, nunca nada de una persona, de una KB ni de una petición: las
// etiquetas son de listas cerradas (la clase de ruta, la familia del código), así que ni la
// cardinalidad ni el contenido dependen de lo que pida nadie.
//
// Con un token (MAE_WEB_METRICAS_TOKEN_FICHERO), /metricas pide «Authorization: Bearer <token>»; la
// salud nunca (la comprobación de la imagen no lleva credenciales, y solo dice un bit).
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Quién contestó una petición del puerto público (servidor.ts, en el orden en que se prueban).
 * «fallo»: una excepción que nadie atendió (el 500 de servidor.ts); se cuenta aparte para poder
 * avisar de ella.
 */
export const CLASES = [
  "ticket",
  "pasarela",
  "revisiones",
  "estaticos",
  "sesion",
  "raiz",
  "antigua",
  "lector",
  "fallo",
] as const;
export type Clase = (typeof CLASES)[number];

/** La familia del código, o «cortada»: la conexión se cerró antes de acabar la respuesta. */
export const FAMILIAS = ["1xx", "2xx", "3xx", "4xx", "5xx", "cortada"] as const;
type Familia = (typeof FAMILIAS)[number];

/**
 * Los límites del histograma de duración, en segundos: los de omisión de los clientes de Prometheus.
 * Cubren desde lo que sirve la memoria (estáticos, milisegundos) hasta el plazo del lector al demonio
 * (10 s por omisión; lector.ts); lo que tarda más cae en +Inf.
 */
export const CUBETAS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;

/** Lo que el servidor sabe en el momento de servir las métricas. */
export interface Medidas {
  sesiones: number;
  websockets: number;
  /** Las líneas del registro de actividad perdidas desde el arranque; null sin registro. */
  registroPerdidas: number | null;
}

/** Lo del proceso (inyectable en las pruebas). */
export interface Proceso {
  memoriaResidente: number;
  heapUsado: number;
  /** Cuándo arrancó, en segundos desde 1970. */
  inicio: number;
}

export function procesoActual(inicio: number): () => Proceso {
  return () => ({
    memoriaResidente: process.memoryUsage.rss(),
    heapUsado: process.memoryUsage().heapUsed,
    inicio,
  });
}

export function familia(estado: number | null): Familia {
  if (estado === null) return "cortada";
  if (estado >= 100 && estado < 200) return "1xx";
  if (estado >= 200 && estado < 300) return "2xx";
  if (estado >= 300 && estado < 400) return "3xx";
  if (estado >= 400 && estado < 500) return "4xx";
  return "5xx";
}

/** Un número en el formato de Prometheus (Go: +Inf, -Inf, NaN). */
function num(n: number): string {
  if (Number.isNaN(n)) return "NaN";
  if (n === Infinity) return "+Inf";
  if (n === -Infinity) return "-Inf";
  return String(n);
}

export interface Metricas {
  /** Una petición del puerto público, ya acabada (o cortada: estado null). */
  peticion(clase: Clase, estado: number | null, segundos: number): void;
  /** El texto de /metricas. */
  texto(medidas: Medidas, demonioListo: boolean | null): string;
}

export function crearMetricas(o: { version: string; proceso: () => Proceso }): Metricas {
  // La versión va en una etiqueta: configuracion.ts solo admite [A-Za-z0-9._-], pero aquí no se
  // confía en eso (una etiqueta con «"» o «\n» rompería el texto entero).
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(o.version)) throw new Error("versión no válida");
  const peticiones = new Map<string, number>();
  const cubetas = new Map<Clase, number[]>();
  const sumas = new Map<Clase, number>();
  const cuentas = new Map<Clase, number>();
  return {
    peticion(clase, estado, segundos) {
      const k = `${clase} ${familia(estado)}`;
      peticiones.set(k, (peticiones.get(k) ?? 0) + 1);
      // Un reloj que va hacia atrás (no debería: servidor.ts usa performance.now) no resta.
      const s = Number.isFinite(segundos) && segundos > 0 ? segundos : 0;
      let c = cubetas.get(clase);
      if (c === undefined) {
        c = CUBETAS.map(() => 0);
        cubetas.set(clase, c);
      }
      for (let i = 0; i < CUBETAS.length; i++) if (s <= (CUBETAS[i] ?? 0)) c[i] = (c[i] ?? 0) + 1;
      sumas.set(clase, (sumas.get(clase) ?? 0) + s);
      cuentas.set(clase, (cuentas.get(clase) ?? 0) + 1);
    },
    texto(m, demonioListo) {
      const p = o.proceso();
      const l: string[] = [];
      const metrica = (nombre: string, tipo: string, ayuda: string) => {
        l.push(`# HELP ${nombre} ${ayuda}`, `# TYPE ${nombre} ${tipo}`);
      };
      metrica("mae_web_info", "gauge", "La construcción que corre (siempre 1).");
      l.push(`mae_web_info{version="${o.version}"} 1`);
      metrica(
        "mae_web_peticiones_total",
        "counter",
        "Peticiones del puerto público acabadas, por quién contestó y la familia del código.",
      );
      // Todas las combinaciones, también las que están a cero: una serie que aparece tarde no deja
      // calcular su ritmo desde el arranque.
      for (const c of CLASES)
        for (const f of FAMILIAS)
          l.push(
            `mae_web_peticiones_total{clase="${c}",codigo="${f}"} ${num(peticiones.get(`${c} ${f}`) ?? 0)}`,
          );
      metrica(
        "mae_web_peticion_segundos",
        "histogram",
        "Lo que tardó cada petición del puerto público, por quién contestó.",
      );
      for (const c of CLASES) {
        const cs = cubetas.get(c) ?? CUBETAS.map(() => 0);
        CUBETAS.forEach((le, i) => {
          l.push(
            `mae_web_peticion_segundos_bucket{clase="${c}",le="${num(le)}"} ${num(cs[i] ?? 0)}`,
          );
        });
        const n = cuentas.get(c) ?? 0;
        l.push(`mae_web_peticion_segundos_bucket{clase="${c}",le="+Inf"} ${num(n)}`);
        l.push(`mae_web_peticion_segundos_sum{clase="${c}"} ${num(sumas.get(c) ?? 0)}`);
        l.push(`mae_web_peticion_segundos_count{clase="${c}"} ${num(n)}`);
      }
      metrica("mae_web_sesiones", "gauge", "Sesiones abiertas en la memoria del servidor.");
      l.push(`mae_web_sesiones ${num(m.sesiones)}`);
      metrica("mae_web_websockets", "gauge", "Conexiones del editor abiertas con el demonio.");
      l.push(`mae_web_websockets ${num(m.websockets)}`);
      if (m.registroPerdidas !== null) {
        metrica(
          "mae_web_registro_perdidas_total",
          "counter",
          "Líneas del registro de actividad perdidas desde el arranque (hay que avisar de cualquiera).",
        );
        l.push(`mae_web_registro_perdidas_total ${num(m.registroPerdidas)}`);
      }
      if (demonioListo !== null) {
        metrica(
          "mae_web_demonio_listo",
          "gauge",
          "1 si el demonio contestó su salud a tiempo en la última sonda; 0 si no.",
        );
        l.push(`mae_web_demonio_listo ${demonioListo ? "1" : "0"}`);
      }
      metrica("process_resident_memory_bytes", "gauge", "Memoria residente del proceso.");
      l.push(`process_resident_memory_bytes ${num(p.memoriaResidente)}`);
      metrica(
        "process_start_time_seconds",
        "gauge",
        "Cuándo arrancó el proceso (segundos desde 1970).",
      );
      l.push(`process_start_time_seconds ${num(p.inicio)}`);
      metrica("nodejs_heap_used_bytes", "gauge", "El montículo de V8 en uso.");
      l.push(`nodejs_heap_used_bytes ${num(p.heapUsado)}`);
      return `${l.join("\n")}\n`;
    },
  };
}

/**
 * Cada cuánto se pregunta de verdad al demonio, como mucho: la salud y las métricas se piden cada
 * pocos segundos (la imagen, cada 30 s; Prometheus, cada 15 o 30), y con más de quien las pide no se
 * le pregunta más. 5 s: un demonio caído se ve antes de la siguiente comprobación de la imagen.
 */
export const SONDA_CADA_MS = 5_000;
/** Lo más que se espera la salud del demonio: menos que el plazo de la comprobación de la imagen (5 s). */
export const SONDA_PLAZO_MS = 3_000;

export interface Sonda {
  /** Si el demonio está listo: el último resultado si es reciente; si no, se le pregunta (una vez). */
  listo(): Promise<boolean>;
}

export function crearSonda(o: {
  demonio: URL;
  ahora: () => number;
  pedir?: typeof fetch;
  cadaMs?: number;
  plazoMs?: number;
}): Sonda {
  const pedir = o.pedir ?? fetch;
  const cadaMs = o.cadaMs ?? SONDA_CADA_MS;
  const plazoMs = o.plazoMs ?? SONDA_PLAZO_MS;
  const url = new URL("/api/health", o.demonio);
  let ultimo: { listo: boolean; en: number } | null = null;
  let enCurso: Promise<boolean> | null = null;
  const preguntar = async (): Promise<boolean> => {
    try {
      const r = await pedir(url, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(plazoMs),
      });
      // El cuerpo no importa ({"status":"ok"}); sin leerlo, la conexión se queda ocupada.
      await r.body?.cancel();
      return r.status === 200;
    } catch {
      return false;
    }
  };
  return {
    listo() {
      if (ultimo !== null && o.ahora() - ultimo.en < cadaMs) return Promise.resolve(ultimo.listo);
      // Las que llegan mientras se pregunta esperan esa misma respuesta: una sola petición al demonio.
      enCurso ??= preguntar().then((listo) => {
        ultimo = { listo, en: o.ahora() };
        enCurso = null;
        return listo;
      });
      return enCurso;
    },
  };
}

/** El token, comparado sin que el tiempo diga cuánto se acertó: las huellas tienen siempre 32 bytes. */
function huella(s: string): Buffer {
  return createHash("sha256").update(s, "latin1").digest();
}

export interface OpcionesInterno {
  metricas: Metricas;
  medidas: () => Medidas;
  sonda: Sonda;
  /** El token de /metricas; sin él, /metricas no pide nada (el puerto ya es interno). */
  token?: string;
  /** Si el servidor está parando: entonces no está listo. */
  parando: () => boolean;
}

const COMUNES = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

export function crearInterno(
  o: OpcionesInterno,
): (req: IncomingMessage, res: ServerResponse) => void {
  const esperado = o.token === undefined ? null : huella(o.token);
  const contestar = (
    req: IncomingMessage,
    res: ServerResponse,
    estado: number,
    tipo: string | null,
    cuerpo: string,
    extra: Record<string, string> = {},
  ) => {
    const b = Buffer.from(cuerpo, "utf8");
    res.writeHead(estado, {
      ...COMUNES,
      ...(tipo === null ? {} : { "Content-Type": tipo }),
      "Content-Length": String(b.length),
      ...extra,
    });
    res.end(req.method === "HEAD" ? undefined : b);
  };
  const json = "application/json; charset=utf-8";
  const autorizado = (req: IncomingMessage): boolean => {
    if (esperado === null) return true;
    const a = req.headers.authorization;
    // El esquema, sin distinguir mayúsculas (RFC 7235 §2.1); el token, exacto.
    if (typeof a !== "string" || !/^bearer /i.test(a)) return false;
    return timingSafeEqual(huella(a.slice("Bearer ".length)), esperado);
  };
  return (req, res) => {
    void (async () => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        contestar(req, res, 405, null, "", { Allow: "GET, HEAD" });
        return;
      }
      const ruta = (req.url ?? "").split("?")[0];
      if (ruta === "/salud/vivo") {
        contestar(req, res, 200, json, '{"vivo":true}\n');
        return;
      }
      if (ruta === "/salud/listo") {
        const listo = !o.parando() && (await o.sonda.listo());
        contestar(req, res, listo ? 200 : 503, json, `{"listo":${String(listo)}}\n`);
        return;
      }
      if (ruta === "/metricas") {
        if (!autorizado(req)) {
          contestar(req, res, 401, null, "", { "WWW-Authenticate": "Bearer" });
          return;
        }
        const listo = await o.sonda.listo();
        contestar(
          req,
          res,
          200,
          "text/plain; version=0.0.4; charset=utf-8",
          o.metricas.texto(o.medidas(), listo),
        );
        return;
      }
      contestar(req, res, 404, null, "");
    })().catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { ...COMUNES, "Content-Length": "0" });
        res.end();
      } else res.destroy();
    });
  };
}
