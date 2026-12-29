// SPDX-License-Identifier: GPL-3.0-or-later
// Las dependencias de npm contra los avisos de seguridad conocidos:
// lo que dice `npm audit --json`, decidido aquí.
//
//   npm audit --json --package-lock-only > auditoria.json || true
//   node desarrollo/auditar-dependencias.ts auditoria.json dependencias-aceptadas.json
//
// Sale con 0 si no hay ningún aviso crítico sin aceptar; con 1 si lo hay (cada uno, en una línea); con
// 2 si no se pudo decidir (npm no llegó al registro, el informe no es uno de npm, la lista de aceptados
// no vale). Los altos se dicen, sin parar: el criterio es «sin vulnerabilidades críticas sin
// aceptar».
//
// Aceptar un aviso es del equipo de desarrollo: dependencias-aceptadas.json, una lista de
// { ghsa, paquete, motivo, quien, hasta }. Cada aceptación vale para ese aviso en ese paquete y hasta
// esa fecha incluida; después, el aviso vuelve a parar, para que alguien lo mire otra vez. Una
// aceptación que ya no casa con ningún aviso se dice, para quitarla.
//
// Lo que sale de aquí es lo público del aviso (su GHSA, el paquete, el título): nada del entorno.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type Severidad = "info" | "low" | "moderate" | "high" | "critical";

export interface Hallazgo {
  ghsa: string;
  paquete: string;
  severidad: Severidad;
  titulo: string;
}

export interface Aceptacion {
  ghsa: string;
  paquete: string;
  motivo: string;
  quien: string;
  /** AAAA-MM-DD, incluida. */
  hasta: string;
}

export interface Decision {
  /** Críticos sin aceptar (o con la aceptación caducada): paran. */
  fallos: Hallazgo[];
  /** Altos: se dicen. */
  avisos: Hallazgo[];
  aceptados: Hallazgo[];
  /** Aceptaciones caducadas que aún casan con un aviso. */
  caducadas: Aceptacion[];
  /** Aceptaciones que no casan con ningún aviso: sobran. */
  sobrantes: Aceptacion[];
  cuentas: Record<Severidad, number>;
}

/** El informe o la lista no son lo que se espera: no se puede decidir. */
export class NoSePuedeDecidir extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "NoSePuedeDecidir";
  }
}

const SEVERIDADES: readonly Severidad[] = ["info", "low", "moderate", "high", "critical"];
const GHSA = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/;
const URL_GHSA = /^https:\/\/github\.com\/advisories\/(GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})$/;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

const esObjeto = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/**
 * Los avisos de un informe de `npm audit --json` (auditReportVersion 2): uno por aviso y paquete. Las
 * entradas de `via` que son texto dicen de qué paquete viene el aviso (las dependencias de un paquete
 * afectado), no son avisos: el aviso está en el paquete que lo tiene.
 */
export function hallazgos(informe: unknown): Hallazgo[] {
  if (!esObjeto(informe)) throw new NoSePuedeDecidir("el informe no es un objeto JSON");
  if ("error" in informe)
    throw new NoSePuedeDecidir("npm no pudo auditar (sin registro, o el registro no contesta)");
  if (informe["auditReportVersion"] !== 2)
    throw new NoSePuedeDecidir("el informe no es de npm audit (auditReportVersion 2)");
  const vulns = informe["vulnerabilities"];
  if (!esObjeto(vulns)) throw new NoSePuedeDecidir("el informe no tiene «vulnerabilities»");
  const vistos = new Map<string, Hallazgo>();
  for (const v of Object.values(vulns)) {
    if (!esObjeto(v) || !Array.isArray(v["via"]))
      throw new NoSePuedeDecidir("una entrada de «vulnerabilities» sin «via»");
    for (const a of v["via"]) {
      if (typeof a === "string") continue;
      if (!esObjeto(a)) throw new NoSePuedeDecidir("un aviso que no es un objeto");
      const m = typeof a["url"] === "string" ? URL_GHSA.exec(a["url"]) : null;
      const severidad = a["severity"];
      const paquete = a["name"];
      if (
        m?.[1] === undefined ||
        typeof paquete !== "string" ||
        !SEVERIDADES.includes(severidad as Severidad)
      )
        // Un aviso que no se sabe leer no se puede dar por bueno.
        throw new NoSePuedeDecidir("un aviso sin GHSA, paquete o severidad reconocibles");
      const h: Hallazgo = {
        ghsa: m[1],
        paquete,
        severidad: severidad as Severidad,
        titulo: typeof a["title"] === "string" ? a["title"] : "",
      };
      vistos.set(`${h.ghsa} ${h.paquete}`, h);
    }
  }
  return [...vistos.values()].sort((a, b) =>
    `${a.paquete} ${a.ghsa}`.localeCompare(`${b.paquete} ${b.ghsa}`),
  );
}

/** La lista de aceptados, comprobada: cualquier entrada que no vale, y no se decide. */
export function aceptaciones(lista: unknown): Aceptacion[] {
  if (!Array.isArray(lista)) throw new NoSePuedeDecidir("la lista de aceptados no es una lista");
  const vistas = new Set<string>();
  return lista.map((e, i) => {
    const n = `aceptado ${String(i + 1)}`;
    if (!esObjeto(e)) throw new NoSePuedeDecidir(`${n}: no es un objeto`);
    const claves = Object.keys(e).sort().join(",");
    if (claves !== "ghsa,hasta,motivo,paquete,quien")
      throw new NoSePuedeDecidir(`${n}: lleva justo ghsa, paquete, motivo, quien y hasta`);
    const { ghsa, paquete, motivo, quien, hasta } = e;
    if (typeof ghsa !== "string" || !GHSA.test(ghsa))
      throw new NoSePuedeDecidir(`${n}: ghsa no es un identificador GHSA`);
    for (const [k, v] of Object.entries({ paquete, motivo, quien }))
      if (typeof v !== "string" || v.trim() === "") throw new NoSePuedeDecidir(`${n}: falta ${k}`);
    if (typeof hasta !== "string" || !FECHA.test(hasta) || Number.isNaN(Date.parse(hasta)))
      throw new NoSePuedeDecidir(`${n}: hasta no es una fecha AAAA-MM-DD`);
    const clave = `${ghsa} ${String(paquete)}`;
    if (vistas.has(clave)) throw new NoSePuedeDecidir(`${n}: repetido`);
    vistas.add(clave);
    return { ghsa, paquete, motivo, quien, hasta } as Aceptacion;
  });
}

/** `hoy`: AAAA-MM-DD (UTC). Una aceptación vale hasta su fecha, incluida. */
export function decidir(hs: readonly Hallazgo[], as: readonly Aceptacion[], hoy: string): Decision {
  const cuentas = Object.fromEntries(SEVERIDADES.map((s) => [s, 0])) as Record<Severidad, number>;
  const d: Decision = {
    fallos: [],
    avisos: [],
    aceptados: [],
    caducadas: [],
    sobrantes: [],
    cuentas,
  };
  const usadas = new Set<Aceptacion>();
  for (const h of hs) {
    cuentas[h.severidad]++;
    const a = as.find((x) => x.ghsa === h.ghsa && x.paquete === h.paquete);
    if (a !== undefined) usadas.add(a);
    if (a !== undefined && a.hasta >= hoy) d.aceptados.push(h);
    else if (h.severidad === "critical") {
      d.fallos.push(h);
      if (a !== undefined) d.caducadas.push(a);
    } else if (h.severidad === "high") d.avisos.push(h);
  }
  d.sobrantes = as.filter((a) => !usadas.has(a));
  return d;
}

/** Las líneas que se escriben. */
export function informe(d: Decision): string[] {
  const l = [`dependencias: ${SEVERIDADES.map((s) => `${s} ${String(d.cuentas[s])}`).join(", ")}`];
  for (const h of d.fallos) l.push(`CRÍTICO sin aceptar: ${h.ghsa} ${h.paquete}: ${h.titulo}`);
  for (const a of d.caducadas)
    l.push(`aceptación caducada (${a.hasta}): ${a.ghsa} ${a.paquete}: hay que volver a mirarlo`);
  for (const h of d.avisos) l.push(`alto (se dice, no para): ${h.ghsa} ${h.paquete}: ${h.titulo}`);
  for (const h of d.aceptados) l.push(`aceptado: ${h.ghsa} ${h.paquete}`);
  for (const a of d.sobrantes)
    l.push(`aceptación que ya no casa con ningún aviso (quitarla): ${a.ghsa} ${a.paquete}`);
  return l;
}

function principal(argv: readonly string[]): number {
  const [rutaInforme, rutaAceptados] = argv;
  if (rutaInforme === undefined || rutaAceptados === undefined) {
    console.error("uso: node desarrollo/auditar-dependencias.ts <auditoria.json> <aceptados.json>");
    return 2;
  }
  try {
    const leerJson = (ruta: string, que: string): unknown => {
      try {
        return JSON.parse(readFileSync(ruta, "utf8"));
      } catch {
        throw new NoSePuedeDecidir(`${que}: no se puede leer como JSON`);
      }
    };
    const hs = hallazgos(leerJson(rutaInforme, "el informe"));
    const as = aceptaciones(leerJson(rutaAceptados, "la lista de aceptados"));
    const d = decidir(hs, as, new Date().toISOString().slice(0, 10));
    for (const linea of informe(d)) console.log(linea);
    return d.fallos.length > 0 ? 1 : 0;
  } catch (e) {
    if (!(e instanceof NoSePuedeDecidir)) throw e;
    console.error(`dependencias: no se puede decidir: ${e.message}`);
    return 2;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exit(principal(process.argv.slice(2)));
