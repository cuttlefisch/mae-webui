// SPDX-License-Identifier: GPL-3.0-or-later
// El acceso por KB. El almacén de una KB solo se alcanza con
// una KbAutorizada, y una KbAutorizada solo la da un Autorizador para una sesión: no hay otra forma de
// leer una página o un índice desde el servicio. Sin acceso y no existe dan lo mismo (null).
//
// Por ahora hay una persona, y el acceso es fijo (AccesoFijo, de la configuración). Más adelante,
// autorizar() presenta el token de la persona a kb/query.capabilities y guarda la respuesta por
// (principal, KB), con un plazo corto (lo acordado con MAE: decide el demonio).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EntradaIndice } from "../lector/almacen.ts";
import { ficheroDePagina } from "../lector/destino-ficheros.ts";

export interface Sesion {
  readonly principal: string;
}

const MARCA: unique symbol = Symbol("KbAutorizada");

/** Lo único que da el almacén de una KB. Solo lo construye un Autorizador. */
export interface KbAutorizada {
  readonly [MARCA]: true;
  readonly kb: string;
  /** Las entradas del índice del almacén (vacío si no lo hay todavía). */
  indice(): EntradaIndice[];
  /** El cuerpo de la página de `id`, o null si el índice no la tiene. */
  pagina(id: string): string | null;
}

export interface Autorizador {
  /** La KB, si la sesión puede leerla; null si no puede o si no existe, sin distinguir. */
  autorizar(sesion: Sesion, kb: string): Promise<KbAutorizada | null>;
  /** Las KB que la sesión puede leer, en orden. */
  kbsDe(sesion: Sesion): Promise<string[]>;
}

/** Una entrada del índice con la forma que el servicio usa; las demás no cuentan. */
function esEntrada(x: unknown): x is EntradaIndice {
  if (typeof x !== "object" || x === null) return false;
  const e = x as Record<string, unknown>;
  return (
    typeof e["id"] === "string" &&
    typeof e["titulo"] === "string" &&
    typeof e["estado"] === "string" &&
    typeof e["pagina"] === "boolean" &&
    (e["motivo"] === undefined || typeof e["motivo"] === "string")
  );
}

/** La KbAutorizada de un almacén en un directorio (src/lector/destino-ficheros.ts). */
function kbDeDirectorio(kb: string, dir: string): KbAutorizada {
  const indice = (): EntradaIndice[] => {
    let texto: string;
    try {
      texto = readFileSync(join(dir, "indice.json"), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    // Un índice roto (a medio escribir a mano, de otra versión) deja la KB sin páginas, no tumba
    // las peticiones: el almacén lo vuelve a escribir en su próxima pasada.
    let v: unknown;
    try {
      v = JSON.parse(texto);
    } catch {
      console.error(`servicio: el índice de una KB no es JSON`);
      return [];
    }
    if (!Array.isArray(v)) return [];
    return v.filter(esEntrada);
  };
  return {
    [MARCA]: true,
    kb,
    indice,
    pagina(id) {
      // Solo un id del índice con página: nunca se arma una ruta con lo que llega en la URL.
      const e = indice().find((x) => x.id === id);
      if (!e?.pagina) return null;
      try {
        return readFileSync(join(dir, "paginas", ficheroDePagina(id)), "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },
  };
}

/**
 * El acceso de ahora: una persona, y las KB que dice la configuración. `almacenes` es KB →
 * directorio de su almacén; `permitidas`, las que puede leer. Una KB permitida sin almacén no existe.
 */
export class AccesoFijo implements Autorizador {
  private readonly almacenes: ReadonlyMap<string, string>;
  private readonly permitidas: ReadonlySet<string>;

  constructor(almacenes: ReadonlyMap<string, string>, permitidas: Iterable<string>) {
    // Un nombre vacío haría de /<kb>/ un «//», un enlace a otro sitio.
    for (const kb of almacenes.keys()) if (kb === "") throw new Error("una KB sin nombre");
    this.almacenes = almacenes;
    this.permitidas = new Set(permitidas);
  }

  // Una sola persona por ahora; una sesión sin principal no lee nada.
  autorizar(sesion: Sesion, kb: string): Promise<KbAutorizada | null> {
    const dir =
      sesion.principal !== "" && this.permitidas.has(kb) ? this.almacenes.get(kb) : undefined;
    return Promise.resolve(dir === undefined ? null : kbDeDirectorio(kb, dir));
  }

  kbsDe(sesion: Sesion): Promise<string[]> {
    if (sesion.principal === "") return Promise.resolve([]);
    return Promise.resolve([...this.almacenes.keys()].filter((k) => this.permitidas.has(k)).sort());
  }
}
