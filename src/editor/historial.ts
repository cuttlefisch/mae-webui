// SPDX-License-Identifier: GPL-3.0-or-later
// El historial de una página (ADR-116 de MAE: kb/history.list, get y diff), sin DOM: leer sus
// respuestas, decir cada versión en palabras y llevar qué lectura de la lista vale. Lo pinta vista-historial.ts; lo prueban las unitarias.
//
// La respuesta se lee campo a campo: lo que falta o tiene otro tipo es un error (FormaInvalida), lo
// que sobra se ignora (MAE puede añadir campos). Un «kind» que no se conoce se dice tal cual, nunca
// como una edición (lo pide MAE).

import { uiLanguage, type Language } from "./idioma.ts";
import { FormaInvalida } from "./forma-invalida.ts";
import { HISTORY_TEXT } from "./textos-historial.ts";

/** La de todos los lectores (forma-invalida.ts): textoDeError la reconoce también aquí. */
export { FormaInvalida };

/** Quién hizo una versión: una persona (su huella o su sujeto) o un relevo (otro demonio, un par). */
export interface Editor {
  kind: string;
  principal: string;
}

/** Una versión de la lista (sin su contenido). */
export interface Version {
  seq: number;
  kind: string;
  /** RFC 3339, UTC, al segundo. */
  creada: string;
  editores: Editor[];
  resumen?: string;
  nombre?: string;
  restauradaDe?: number;
  podada: boolean;
}

export interface PaginaDeHistorial {
  versiones: Version[];
  /** El before_seq de la página siguiente (más vieja), o null si esta acaba en la versión 1. */
  siguiente: number | null;
}

/** Cuántas versiones se piden cada vez (MAE admite de 1 a 500). */
export const VERSIONES_POR_PAGINA = 20;

const obj = (v: unknown, donde: string): Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new FormaInvalida(donde);
  return v as Record<string, unknown>;
};
const entero = (v: unknown, donde: string): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new FormaInvalida(donde);
  return v;
};
const texto = (v: unknown, donde: string): string => {
  if (typeof v !== "string") throw new FormaInvalida(donde);
  return v;
};
const opcional = <T>(v: unknown, f: (x: unknown) => T): T | undefined =>
  v === undefined || v === null ? undefined : f(v);

/** La respuesta de kb/history.list, leída. */
export function leerListaHistorial(r: unknown): PaginaDeHistorial {
  const o = obj(r, "kb/history.list");
  if (!Array.isArray(o["versions"])) throw new FormaInvalida("versions");
  const versiones = o["versions"].map((v, i): Version => {
    const x = obj(v, `versions[${String(i)}]`);
    if (!Array.isArray(x["editors"])) throw new FormaInvalida(`versions[${String(i)}].editors`);
    const resumen = opcional(x["summary"], (y) => texto(y, "summary"));
    const nombre = opcional(x["name"], (y) => texto(y, "name"));
    const restauradaDe = opcional(x["restored_from"], (y) => entero(y, "restored_from"));
    return {
      seq: entero(x["seq"], `versions[${String(i)}].seq`),
      kind: texto(x["kind"], `versions[${String(i)}].kind`),
      creada: texto(x["created_at"], `versions[${String(i)}].created_at`),
      editores: x["editors"].map((e, j) => {
        const ed = obj(e, `editors[${String(j)}]`);
        return {
          kind: texto(ed["kind"], "editor.kind"),
          principal: texto(ed["principal"], "principal"),
        };
      }),
      ...(resumen === undefined || resumen === "" ? {} : { resumen }),
      ...(nombre === undefined || nombre === "" ? {} : { nombre }),
      ...(restauradaDe === undefined ? {} : { restauradaDe }),
      podada: x["pruned"] === true,
    };
  });
  const siguiente = o["next"] === null ? null : entero(o["next"], "next");
  return { versiones, siguiente };
}

/** El contenido de una versión (kb/history.get). */
export interface ContenidoDeVersion {
  seq: number;
  titulo: string;
  cuerpo: string;
  etiquetas: string[];
  propiedades: [string, string][];
  estado?: string;
  prioridad?: string;
  /** Lo que MAE dice de su comprobación (verification.ok). */
  verificada: boolean;
}

/** Un valor que no es texto se enseña en JSON, tal cual. */
const enTexto = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));

/** La respuesta de kb/history.get, leída. */
export function leerVersion(r: unknown): ContenidoDeVersion {
  const o = obj(r, "kb/history.get");
  const c = obj(o["content"], "content");
  if (!Array.isArray(c["tags"])) throw new FormaInvalida("content.tags");
  const ok = obj(o["verification"], "verification")["ok"];
  if (typeof ok !== "boolean") throw new FormaInvalida("verification.ok");
  const estado = opcional(c["todo_state"], enTexto);
  const prioridad = opcional(c["priority"], enTexto);
  return {
    seq: entero(o["seq"], "seq"),
    titulo: texto(c["title"], "content.title"),
    cuerpo: texto(c["body"], "content.body"),
    etiquetas: c["tags"].map((x) => texto(x, "content.tags")),
    propiedades: Object.entries(obj(c["properties"], "content.properties")).map(([k, v]) => [
      k,
      enTexto(v),
    ]),
    ...(estado === undefined ? {} : { estado }),
    ...(prioridad === undefined ? {} : { prioridad }),
    verificada: ok,
  };
}

/** Un campo que cambia entre dos versiones. */
export interface Cambio {
  campo: string;
  texto: string;
}

/**
 * La respuesta de kb/history.diff, leída. El ejemplo de MAE solo trae un cambio de texto
 * ({unified}); otra forma de cambio se enseña en JSON, sin interpretarla.
 */
export function leerDiferencias(r: unknown): Cambio[] {
  const o = obj(r, "kb/history.diff");
  if (!Array.isArray(o["changes"])) throw new FormaInvalida("changes");
  return o["changes"].map((v) => {
    const x = obj(v, "changes[]");
    const cambio = obj(x["change"], "change");
    const unified = cambio["unified"];
    return {
      campo: texto(x["field"], "field"),
      texto: typeof unified === "string" ? unified : JSON.stringify(cambio),
    };
  });
}

/**
 * Qué lectura de la lista vale y cuál es la última versión vista (sobre la que se restaura). Cada
 * lectura desde el principio deja atrás las de antes: una respuesta que llega después no cuenta.
 */
export class LecturaDeHistorial {
  generacion = 0;
  /** La primera de la primera página; null mientras no ha llegado. */
  latest: number | null = null;

  desdeElPrincipio(): void {
    this.generacion++;
    this.latest = null;
  }

  /** Llega una página pedida en `generacion` con `antes` (null, la primera). false: ya no vale. */
  llega(generacion: number, antes: number | null, p: PaginaDeHistorial): boolean {
    if (generacion !== this.generacion) return false;
    if (antes === null) this.latest = p.versiones[0]?.seq ?? null;
    return true;
  }
}

/**
 * Si, tras una restauración que no se dio por hecha con este kind, hay que leer el historial otra vez:
 * la página cambió mientras tanto (stale_version), o no llegó la respuesta y puede que se haya
 * restaurado (no_answer): lo que pasó, se ve en el historial.
 */
export function releerTras(kind: string | undefined): boolean {
  return kind === "stale_version" || kind === "no_answer";
}

/** Lo que es una versión, en palabras. */
export function textoDeTipo(v: Version, idioma: Language = uiLanguage()): string {
  const t = HISTORY_TEXT[idioma];
  switch (v.kind) {
    case "named":
      return v.nombre === undefined ? t.named : `«${v.nombre}»`;
    case "rollback":
      return v.restauradaDe === undefined ? t.rolledBack : t.rolledBackFrom(v.restauradaDe);
    case "edit":
    case "import":
    case "seed":
    case "rebirth":
    case "delete":
    case "pruned":
      return t.kinds[v.kind];
    default:
      // Uno que no se conoce, tal cual: nunca como una edición.
      return v.kind;
  }
}

const corta = (h: string) => (h.length > 15 ? `${h.slice(0, 15)}…` : h);

/**
 * Quién, en palabras: «tú» si es la huella de quien mira; si no, la huella corta (o el sujeto); un
 * relevo, por lo que es. Varios, separados por comas.
 */
export function textoDeQuien(
  v: Version,
  yo: string | undefined,
  idioma: Language = uiLanguage(),
): string {
  const t = HISTORY_TEXT[idioma];
  if (v.editores.length === 0) return "—";
  return v.editores
    .map((e) =>
      e.kind === "principal"
        ? e.principal === yo
          ? t.you
          : corta(e.principal)
        : e.kind === "signed-relay"
          ? t.signedRelay
          : e.kind === "mesh-peer"
            ? t.meshPeer
            : `${e.kind}: ${corta(e.principal)}`,
    )
    .join(", ");
}

/** Cuándo, en palabras del idioma y la zona de quien mira (Intl). Si no se lee, tal cual. */
export function textoDeCuando(creada: string, idioma: Language = uiLanguage()): string {
  const t = Date.parse(creada);
  if (Number.isNaN(t)) return creada;
  return new Intl.DateTimeFormat(HISTORY_TEXT[idioma].locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(t);
}
