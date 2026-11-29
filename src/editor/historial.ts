// SPDX-License-Identifier: GPL-3.0-or-later
// El historial de una página (ADR-116 de MAE, P1–P3: kb/history.list), sin DOM: leer su respuesta y
// decir cada versión en palabras. Lo pinta vista-historial.ts; lo prueban las unitarias.
//
// La respuesta se lee campo a campo: lo que falta o tiene otro tipo es un error (FormaInvalida), lo
// que sobra se ignora (MAE puede añadir campos). Un «kind» que no se conoce se dice tal cual, nunca
// como una edición (lo pide MAE).

export class FormaInvalida extends Error {
  override name = "FormaInvalida";
}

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

/** Lo que es una versión, en palabras. */
export function textoDeTipo(v: Version): string {
  switch (v.kind) {
    case "edit":
      return "Edición";
    case "named":
      return v.nombre === undefined ? "Versión con nombre" : `«${v.nombre}»`;
    case "rollback":
      return v.restauradaDe === undefined
        ? "Restaurada"
        : `Restaurada desde la versión ${String(v.restauradaDe)}`;
    case "import":
      return "Importada";
    case "seed":
      return "Sembrada";
    case "rebirth":
      return "Vuelta a crear";
    case "delete":
      return "Quitada";
    case "pruned":
      return "Podada";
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
export function textoDeQuien(v: Version, yo: string | undefined): string {
  if (v.editores.length === 0) return "—";
  return v.editores
    .map((e) =>
      e.kind === "principal"
        ? e.principal === yo
          ? "tú"
          : corta(e.principal)
        : e.kind === "signed-relay"
          ? "un relevo firmado"
          : e.kind === "mesh-peer"
            ? "otro demonio"
            : `${e.kind}: ${corta(e.principal)}`,
    )
    .join(", ");
}

/** Cuándo, en palabras del idioma y la zona de quien mira (Intl). Si no se lee, tal cual. */
export function textoDeCuando(creada: string, idioma = "es"): string {
  const t = Date.parse(creada);
  if (Number.isNaN(t)) return creada;
  return new Intl.DateTimeFormat(idioma, { dateStyle: "medium", timeStyle: "short" }).format(t);
}
