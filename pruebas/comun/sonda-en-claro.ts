// SPDX-License-Identifier: GPL-3.0-or-later
// La sonda de pruebas/entorno/seguridad.test.ts: un `$/ping` sin TLS a una dirección y un puerto, y
// qué pasó con la conexión. El demonio, cuando se le llega, contesta siempre algo (a un `$/ping` en
// claro, una alerta TLS de 7 bytes, medido); lo que no es el demonio, no.
//
// Por qué no basta con «hubo error o no»: Docker sin privilegios (rootlessport) escucha en
// 0.0.0.0:<puerto> de la máquina aunque el compose publique solo 127.0.0.1. Por otra dirección acepta
// la conexión y la corta en seguida (un RST, unos 5 ms medidos), sin reenviarla al contenedor. Con
// carga, el corte llegó después del plazo, y la sonda de antes (1,5 s, sin distinguir) lo tomó por
// alguien que escucha. Ahora cada intento dice qué vio:
// - rechazada: la conexión no se abrió (ECONNREFUSED, u otro error antes de conectar);
// - cortada: se abrió (o no llegó a decirse) y la cortaron sin mandar ni un byte (ECONNRESET, o un
//   fin de flujo);
// - datos: llegó algo: alguien escucha y contesta;
// - pendiente: al acabar el plazo, ni corte ni datos. No se sabe: se repite con un plazo más largo,
//   y si sigue sin saberse, la prueba falla y lo dice (nunca pasa callando).
import { execFileSync } from "node:child_process";
import { connect as tcp } from "node:net";
import { enmarcar } from "../../src/demonio/marcos.ts";

export type Sonda =
  | { tipo: "rechazada"; conecto: boolean; codigo: string }
  | { tipo: "cortada"; conecto: boolean; codigo: string }
  | { tipo: "datos"; conecto: boolean; recibido: Buffer }
  | { tipo: "pendiente"; conecto: boolean };

/** Lo que se sabe de un puerto: nadie contesta («no»), alguien contesta («sí») o «sin saber». */
export type Alcance = "no" | "sí" | "sin saber";

/**
 * Los plazos de cada intento, mientras siga pendiente. El primero, más que los 1,5 s que se quedaron
 * cortos con carga (dos veces); el corte normal llega en unos 5 ms, así que 2 s son 400 veces eso.
 * Cada uno más largo que el anterior, y pocos: si con 17 s en total no se sabe, algo va mal, y se
 * dice. Lo que tarda una prueba en el peor caso sale de aquí (`tiempoMaximo`).
 */
export const PLAZOS_MS: readonly number[] = [2_000, 5_000, 10_000];

const PING = enmarcar({ jsonrpc: "2.0", id: 1, method: "$/ping" });

/** Un intento: conecta, manda un `$/ping` en claro y espera, como mucho `ms`, a ver qué pasa. */
export function sondaEnClaro(host: string, puerto: number, ms: number): Promise<Sonda> {
  return new Promise((resolver) => {
    const s = tcp({ host, port: puerto });
    const trozos: Buffer[] = [];
    let conecto = false;
    let hecho = false;
    // El plazo: lo que no se haya resuelto al acabar, pendiente.
    const reloj = setTimeout(() => {
      fin({ tipo: "pendiente", conecto });
    }, ms);
    // Lo que llegó manda: si llegaron datos, alguien contestó, lo corten después o no.
    const fin = (sin: Sonda) => {
      if (hecho) return;
      hecho = true;
      clearTimeout(reloj);
      s.destroy();
      resolver(
        trozos.length > 0 ? { tipo: "datos", conecto, recibido: Buffer.concat(trozos) } : sin,
      );
    };
    s.on("connect", () => {
      conecto = true;
      s.write(PING);
    });
    s.on("data", (b: Buffer) => trozos.push(b));
    s.on("error", (e: NodeJS.ErrnoException) => {
      const codigo = e.code ?? e.message;
      // Un ECONNRESET puede llegar antes que el aviso de conexión (medido con rootlessport): también
      // es una conexión que se abrió y se cortó.
      fin(
        codigo === "ECONNRESET" || conecto
          ? { tipo: "cortada", conecto, codigo }
          : { tipo: "rechazada", conecto, codigo },
      );
    });
    s.on("end", () => {
      fin({ tipo: "cortada", conecto, codigo: "EOF" });
    });
    s.on("close", () => {
      fin({ tipo: "cortada", conecto, codigo: "cierre" });
    });
  });
}

export function alcance(s: Sonda): Alcance {
  switch (s.tipo) {
    case "rechazada":
    case "cortada":
      return "no";
    case "datos":
      return "sí";
    case "pendiente":
      return "sin saber";
  }
}

export interface Resultado {
  alcance: Alcance;
  /** Cada intento, en orden; el último es el que cuenta. */
  intentos: Sonda[];
  /** Lo que llegó en el último intento (vacío si no llegó nada). */
  recibido: Buffer;
}

/** Intentos con los `plazos` dados, mientras el anterior quede pendiente. */
export async function sondearEnClaro(
  host: string,
  puerto: number,
  plazos: readonly number[] = PLAZOS_MS,
): Promise<Resultado> {
  const intentos: Sonda[] = [];
  for (const ms of plazos) {
    const s = await sondaEnClaro(host, puerto, ms);
    intentos.push(s);
    if (s.tipo !== "pendiente") break;
  }
  const ultimo = intentos.at(-1);
  if (ultimo === undefined) throw new Error("sondearEnClaro sin ningún plazo");
  return {
    alcance: alcance(ultimo),
    intentos,
    recibido: ultimo.tipo === "datos" ? ultimo.recibido : Buffer.alloc(0),
  };
}

/** Lo que tarda como mucho `sondearEnClaro` con `plazos`, más un margen para conectar y cerrar. */
export function tiempoMaximo(sondas: number, plazos: readonly number[] = PLAZOS_MS): number {
  return sondas * plazos.reduce((a, b) => a + b, 0) + 10_000;
}

/** Quién escucha en `puerto` (`ss -ltnp`), para el mensaje de un fallo. */
export function quienEscucha(puerto: number): string {
  try {
    const salida = execFileSync("ss", ["-ltnpH", `sport = :${String(puerto)}`], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return salida === "" ? "(nadie)" : salida;
  } catch (e) {
    return `(no se pudo preguntar a ss: ${e instanceof Error ? e.message : String(e)})`;
  }
}

function describir(s: Sonda): string {
  const conecto = s.conecto ? "conectó" : "no conectó";
  switch (s.tipo) {
    case "rechazada":
    case "cortada":
      return `${s.tipo} (${conecto}, ${s.codigo})`;
    case "datos":
      return `datos (${conecto}, ${String(s.recibido.length)} bytes: ${s.recibido.subarray(0, 32).toString("hex")})`;
    case "pendiente":
      return `pendiente (${conecto})`;
  }
}

/** El mensaje de un fallo: qué dio cada intento y quién escucha en el puerto. */
export function explicar(host: string, puerto: number, r: Resultado): string {
  return [
    `${host}:${String(puerto)}: ${r.alcance}` +
      (r.alcance === "sin saber" ? ` tras ${String(r.intentos.length)} intentos` : ""),
    ...r.intentos.map((s, i) => `  intento ${String(i + 1)}: ${describir(s)}`),
    `quién escucha en :${String(puerto)} (ss -ltnp):`,
    quienEscucha(puerto),
  ].join("\n");
}
