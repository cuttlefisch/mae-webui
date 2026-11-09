// SPDX-License-Identifier: GPL-3.0-or-later
// El almacén de lectura en un directorio: una página HTML por nodo (paginas/<nombre>.html), el índice
// (indice.json) y el estado de la última pasada (estado.json). Todo se escribe en un fichero aparte y
// se cambia de nombre: quien lee nunca ve un fichero a medias. Lo que dejó a medio escribir un
// proceso que se cortó (*.<pid>.nuevo, de un pid que ya no vive) se quita al empezar; el de un
// proceso que sigue vivo (otro almacén en el mismo directorio) no se toca.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DestinoAlmacen, EntradaIndice, EstadoPasada } from "./almacen.ts";

/** El nombre más largo que se usa tal cual (los sistemas de ficheros paran en 255 bytes). */
const LARGO_MAXIMO = 200;

/**
 * El nombre de fichero de la página de un nodo: el identificador codificado (sin "/", ni "." ni
 * ".."). Si es demasiado largo, "%H" y su huella: encodeURIComponent nunca escribe "%H", así que no
 * choca con ningún nombre codificado.
 */
export function ficheroDePagina(id: string): string {
  const codificado = encodeURIComponent(id).replace(/\./g, "%2E");
  const nombre =
    Buffer.byteLength(codificado) <= LARGO_MAXIMO
      ? codificado
      : `%H${createHash("sha256").update(id).digest("hex")}`;
  return `${nombre}.html`;
}

const TEMPORAL = ".nuevo";

/** Si el proceso que escribía un temporal sigue vivo (entonces no es un resto). */
function vivo(fichero: string): boolean {
  const pid = /\.(\d+)\.nuevo$/.exec(fichero)?.[1];
  if (pid === undefined) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (e) {
    // EPERM: existe, pero es de otro usuario.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class DestinoFicheros implements DestinoAlmacen {
  private readonly dir: string;
  private readonly paginas: string;

  constructor(dir: string) {
    this.dir = dir;
    this.paginas = join(dir, "paginas");
    mkdirSync(this.paginas, { recursive: true });
    for (const d of [this.dir, this.paginas]) {
      for (const f of readdirSync(d)) {
        if (f.endsWith(TEMPORAL) && !vivo(f)) rmSync(join(d, f), { force: true });
      }
    }
  }

  private escribir(ruta: string, contenido: string): void {
    const temporal = `${ruta}.${String(process.pid)}${TEMPORAL}`;
    writeFileSync(temporal, contenido);
    renameSync(temporal, ruta);
  }

  leerIndice(): Map<string, EntradaIndice> {
    let texto: string;
    try {
      texto = readFileSync(join(this.dir, "indice.json"), "utf8");
    } catch {
      return new Map();
    }
    const entradas = JSON.parse(texto) as EntradaIndice[];
    return new Map(entradas.map((e) => [e.id, e]));
  }

  escribirPagina(id: string, html: string): void {
    this.escribir(join(this.paginas, ficheroDePagina(id)), html);
  }

  escribirIndice(entradas: readonly EntradaIndice[]): void {
    this.escribir(join(this.dir, "indice.json"), `${JSON.stringify(entradas, null, 1)}\n`);
  }

  podar(conservar: ReadonlySet<string>): void {
    const nombres = new Set([...conservar].map(ficheroDePagina));
    for (const f of readdirSync(this.paginas)) {
      if (!nombres.has(f) && !f.endsWith(TEMPORAL)) rmSync(join(this.paginas, f), { force: true });
    }
  }

  escribirEstado(estado: EstadoPasada): void {
    this.escribir(join(this.dir, "estado.json"), `${JSON.stringify(estado, null, 1)}\n`);
  }
}
