// SPDX-License-Identifier: GPL-3.0-or-later
// Comparar lo que manda el demonio con una plantilla del guion de C (pruebas/datos/c-script-v3.json),
// con las mismas reglas que la prueba de MAE que lo reproduce (daemon/tests/ws_client_script_e2e.rs,
// `conforms`): un objeto lleva exactamente las claves de la plantilla (otras, solo si se nombran);
// "<…>" es cualquier texto no vacío; los valores de ejemplo del guion (un ticket, un principal, una
// fecha) se cambian por el valor de verdad o por una comprobación de forma; lo demás, literal.
import { isDeepStrictEqual } from "node:util";

/** Cómo se comprueba un valor de ejemplo del guion. */
export type Comprobacion =
  /** Igual a este valor. Para una clave de la plantilla ("<clientID>"), la clave de verdad. */
  | { igual: unknown }
  /** RFC 3339 en UTC, en segundos enteros: la forma de los ejemplos del guion. */
  | "rfc3339"
  /** 256 bits en base64url sin relleno: 43 caracteres. */
  | "ticket";

export type Sustituciones = ReadonlyMap<string, Comprobacion>;

const esObjeto = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const json = (v: unknown): string => (v === undefined ? "nada" : JSON.stringify(v));

function rfc3339(s: unknown): boolean {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s)) return false;
  const t = Date.parse(s);
  // Una fecha que no existe (el 30 de febrero, las 25:00) no vuelve igual.
  return !Number.isNaN(t) && new Date(t).toISOString() === s.replace("Z", ".000Z");
}

function ticket(s: unknown): boolean {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(s)) return false;
  const bytes = Buffer.from(s, "base64url");
  // Los bits de relleno del último carácter, a cero: si no, dos textos serían el mismo ticket.
  return bytes.length === 32 && bytes.toString("base64url") === s;
}

function texto(
  quiere: string,
  tiene: unknown,
  subs: Sustituciones,
  ruta: string,
  dif: string[],
): void {
  const mal = (por: string): void => {
    dif.push(`${ruta}: ${por}, llegó ${json(tiene)}`);
  };
  const c = subs.get(quiere);
  if (c === "rfc3339") {
    if (!rfc3339(tiene)) mal("se esperaba RFC 3339 en UTC con segundos enteros");
  } else if (c === "ticket") {
    if (!ticket(tiene)) mal("se esperaban 256 bits en 43 caracteres base64url");
  } else if (c !== undefined) {
    if (!isDeepStrictEqual(tiene, c.igual)) mal(`se esperaba ${json(c.igual)}`);
  } else if (quiere.startsWith("<") && quiere.endsWith(">")) {
    if (typeof tiene !== "string" || tiene === "")
      mal(`se esperaba un texto no vacío para ${quiere}`);
  } else if (tiene !== quiere) {
    mal(`se esperaba ${json(quiere)}`);
  }
}

/** Todo en lo que `tiene` no es como la plantilla `quiere`; nada si lo es. */
export function diferencias(
  quiere: unknown,
  tiene: unknown,
  subs: Sustituciones = new Map(),
  extra: readonly string[] = [],
  ruta = "$",
): string[] {
  const dif: string[] = [];
  if (esObjeto(quiere)) {
    if (!esObjeto(tiene)) return [`${ruta}: se esperaba un objeto, llegó ${json(tiene)}`];
    const claves: string[] = [];
    for (const [k, v] of Object.entries(quiere)) {
      // Una clave de la plantilla ("<clientID>") nombra una de verdad.
      const c = subs.get(k);
      const clave = typeof c === "object" && typeof c.igual === "string" ? c.igual : k;
      claves.push(clave);
      if (Object.hasOwn(tiene, clave)) {
        dif.push(...diferencias(v, tiene[clave], subs, extra, `${ruta}.${clave}`));
      } else {
        dif.push(`${ruta}: falta la clave «${clave}» en ${json(tiene)}`);
      }
    }
    for (const k of Object.keys(tiene)) {
      if (!claves.includes(k) && !extra.includes(k)) {
        dif.push(`${ruta}: la clave «${k}» no está en la plantilla, en ${json(tiene)}`);
      }
    }
  } else if (Array.isArray(quiere)) {
    if (!Array.isArray(tiene) || tiene.length !== quiere.length) {
      return [`${ruta}: se esperaba ${json(quiere)}, llegó ${json(tiene)}`];
    }
    quiere.forEach((v, i) => {
      dif.push(...diferencias(v, tiene[i], subs, extra, `${ruta}[${String(i)}]`));
    });
  } else if (typeof quiere === "string") {
    texto(quiere, tiene, subs, ruta, dif);
  } else if (!isDeepStrictEqual(quiere, tiene)) {
    dif.push(`${ruta}: se esperaba ${json(quiere)}, llegó ${json(tiene)}`);
  }
  return dif;
}
