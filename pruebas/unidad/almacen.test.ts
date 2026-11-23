// SPDX-License-Identifier: GPL-3.0-or-later
// El almacén de lectura, con una KB de mentira y mae-org de verdad: qué compone, cuándo, y qué
// dice cuando no puede.
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { componer } from "../../src/mae-org/componer";
import { mapaDeEnlaces } from "../../src/mae-org/enlaces";
import {
  Almacen,
  type DestinoAlmacen,
  type EntradaIndice,
  type EstadoPasada,
  type FuenteKb,
  listarTodo,
  type NodoListado,
  type PaginaLista,
} from "../../src/lector/almacen";
import { DestinoFicheros, ficheroDePagina } from "../../src/lector/destino-ficheros";
import { FuenteMae } from "../../src/lector/fuente-mae";
import { COMPOSITOR, FORMATO_ALMACEN, MUESTRAS } from "../../src/lector/compositor";
import { maeOrg } from "./maeorg";

interface NodoFalso {
  titulo: string;
  cuerpo: string;
  version: number;
  truncado?: boolean;
  noDisponible?: boolean;
}

/** Una KB de mentira: lista por páginas en el orden de los bytes (como el demonio) y trae nodos. */
class KbFalsa implements FuenteKb {
  readonly nodos = new Map<string, NodoFalso>();
  limite = 2;
  traidos: string[] = [];
  /** El título que trae un nodo no disponible (MAE a veces da el de la colección). */
  tituloSiNoDisponible: string | undefined;
  fallaAlTraer = new Set<string>();

  poner(id: string, titulo: string, cuerpo: string): void {
    const v = this.nodos.get(id)?.version ?? 0;
    this.nodos.set(id, { titulo, cuerpo, version: v + 1 });
  }

  private ordenados(): string[] {
    return [...this.nodos.keys()].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  }

  listar(after: string | undefined): Promise<PaginaLista> {
    const ids = this.ordenados();
    const desde =
      after === undefined
        ? 0
        : ids.findIndex((i) => Buffer.compare(Buffer.from(i), Buffer.from(after)) > 0);
    const resto = desde < 0 ? [] : ids.slice(desde);
    const pagina = resto.slice(0, this.limite);
    const nodes: NodoListado[] = pagina.map((id) => {
      const n = this.nodos.get(id) as NodoFalso;
      return n.noDisponible
        ? {
            id,
            unavailable: true,
            ...(this.tituloSiNoDisponible === undefined
              ? {}
              : { title: this.tituloSiNoDisponible }),
          }
        : { id, version: `v${String(n.version)}`, title: n.titulo };
    });
    return Promise.resolve({
      nodes,
      next_after: resto.length > this.limite ? (pagina.at(-1) ?? null) : null,
    });
  }

  traer(id: string): Promise<{ version: string; body: string; body_truncated: boolean }> {
    this.traidos.push(id);
    if (this.fallaAlTraer.has(id)) return Promise.reject(new Error("no está"));
    const n = this.nodos.get(id) as NodoFalso;
    return Promise.resolve({
      version: `v${String(n.version)}`,
      body: n.cuerpo,
      body_truncated: n.truncado === true,
    });
  }
}

/** Un destino en memoria que apunta en qué orden se escribe. */
class DestinoMemoria implements DestinoAlmacen {
  readonly paginas = new Map<string, string>();
  indice: EntradaIndice[] = [];
  readonly operaciones: string[] = [];
  leerIndice(): Map<string, EntradaIndice> {
    return new Map(this.indice.map((e) => [e.id, structuredClone(e)]));
  }
  escribirPagina(id: string, html: string): void {
    this.paginas.set(id, html);
    this.operaciones.push(`pagina ${id}`);
  }
  escribirIndice(entradas: readonly EntradaIndice[]): void {
    this.indice = structuredClone([...entradas]);
    this.operaciones.push("indice");
  }
  podar(conservar: ReadonlySet<string>): void {
    for (const id of [...this.paginas.keys()]) if (!conservar.has(id)) this.paginas.delete(id);
    this.operaciones.push("podar");
  }
  estado: EstadoPasada | undefined;
  escribirEstado(e: EstadoPasada): void {
    this.estado = structuredClone(e);
    this.operaciones.push("estado");
  }
}

function montar(
  compositor = "c1",
  componerCon = (e: Parameters<typeof componer>[1]) => componer(maeOrg, e),
) {
  const kb = new KbFalsa();
  const destino = new DestinoMemoria();
  const almacen = () => new Almacen({ fuente: kb, destino, componer: componerCon, compositor });
  return { kb, destino, almacen };
}

/** Lo que compondría la vista previa con el mismo texto y el mapa de la lista. */
function esperado(kb: KbFalsa, id: string): string {
  // El título como lo pone el índice del editor: sin espacios en los extremos; vacío, el
  // identificador (escrito aquí aparte, no con la función del almacén).
  const enlaces = mapaDeEnlaces(
    [...kb.nodos].map(([i, n]) => ({
      id: i,
      titulo: n.titulo.trim() === "" ? i : n.titulo.trim(),
    })),
  );
  return componer(maeOrg, { texto: (kb.nodos.get(id) as NodoFalso).cuerpo, enlaces }).html;
}

describe("el almacén de lectura", () => {
  it("la primera pasada compone todo, y el índice va el último", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "* Uno\nVer [[id:n2]].\n");
    kb.poner("n2", "Dos", "* Dos\n");
    kb.poner("n3", "Tres", "* Tres\n");
    const r = await almacen().sincronizar();
    expect(r).toEqual({ compuestos: 3, borrados: 0, errores: 0 });
    expect([...destino.paginas.keys()].sort()).toEqual(["n1", "n2", "n3"]);
    // Las páginas, después el índice (una vez), después lo que sobra, y el estado de la pasada.
    expect(destino.operaciones.slice(-3)).toEqual(["indice", "podar", "estado"]);
    expect(destino.operaciones.filter((o) => o === "indice")).toHaveLength(1);
    expect(destino.indice.map((e) => [e.id, e.version, e.estado, e.compositor])).toEqual([
      ["n1", "v1", "al-dia", "c1"],
      ["n2", "v1", "al-dia", "c1"],
      ["n3", "v1", "al-dia", "c1"],
    ]);
  });

  it("cada página es, tal cual, lo que compone mae-org con su cuerpo y el mapa de enlaces de la lista", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "  Uno con espacios  ", "* Uno\nVer [[id:n2]] y [[id:n3]] y [[id:nada]].\n");
    kb.poner("n2", "Dos", "Texto *con* /formato/.\n");
    kb.poner("n3", "", "Sin título: el enlace lleva su identificador.\n");
    await almacen().sincronizar();
    for (const id of ["n1", "n2", "n3"]) expect(destino.paginas.get(id)).toBe(esperado(kb, id));
    // El título del índice, con el mismo criterio que el del editor.
    expect(destino.indice.map((e) => e.titulo)).toEqual(["Uno con espacios", "Dos", "n3"]);
  });

  it("otra pasada sin cambios no trae ni compone nada", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "uno");
    kb.poner("n2", "Dos", "dos");
    await almacen().sincronizar();
    kb.traidos = [];
    destino.operaciones.length = 0;
    expect(await almacen().sincronizar()).toEqual({ compuestos: 0, borrados: 0, errores: 0 });
    expect(kb.traidos).toEqual([]);
    expect(destino.operaciones).toEqual(["indice", "podar", "estado"]);
  });

  it("un nodo que cambia: se trae y se compone solo ese", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "uno");
    kb.poner("n2", "Dos", "dos");
    await almacen().sincronizar();
    kb.traidos = [];
    kb.poner("n2", "Dos", "dos, cambiado");
    expect(await almacen().sincronizar()).toEqual({ compuestos: 1, borrados: 0, errores: 0 });
    expect(kb.traidos).toEqual(["n2"]);
    expect(destino.paginas.get("n2")).toBe(esperado(kb, "n2"));
    expect(destino.indice.find((e) => e.id === "n2")?.version).toBe("v2");
  });

  it("un título que cambia recompone las páginas que enlazan a ese nodo (todas)", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "Ver [[id:n2]].");
    kb.poner("n2", "Dos", "dos");
    await almacen().sincronizar();
    const antes = destino.paginas.get("n1");
    kb.poner("n2", "Dos, otro título", "dos");
    expect((await almacen().sincronizar()).compuestos).toBe(2);
    expect(destino.paginas.get("n1")).not.toBe(antes);
    expect(destino.paginas.get("n1")).toBe(esperado(kb, "n1"));
  });

  it("un nodo nuevo y uno que se va: el nuevo se compone, el otro se borra, y los enlaces a ellos cambian", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "Ver [[id:n2]] y [[id:n3]].");
    kb.poner("n2", "Dos", "dos");
    await almacen().sincronizar();
    kb.nodos.delete("n2");
    kb.poner("n3", "Tres", "tres");
    const r = await almacen().sincronizar();
    expect(r.borrados).toBe(1);
    expect([...destino.paginas.keys()].sort()).toEqual(["n1", "n3"]);
    expect(destino.indice.map((e) => e.id)).toEqual(["n1", "n3"]);
    expect(destino.paginas.get("n1")).toBe(esperado(kb, "n1"));
  });

  it("un nodo que se va, solo: las páginas que lo enlazaban se recomponen (el enlace ya no lleva a nada)", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "Ver [[id:n2]].");
    kb.poner("n2", "Dos", "dos");
    await almacen().sincronizar();
    const antes = destino.paginas.get("n1");
    kb.nodos.delete("n2");
    const r = await almacen().sincronizar();
    expect(r).toEqual({ compuestos: 1, borrados: 1, errores: 0 });
    expect(destino.paginas.get("n1")).not.toBe(antes);
    expect(destino.paginas.get("n1")).toBe(esperado(kb, "n1"));
  });

  it("un nodo que el demonio no puede leer se queda como estaba, marcado, y no se borra", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "uno");
    await almacen().sincronizar();
    const pagina = destino.paginas.get("n1");
    (kb.nodos.get("n1") as NodoFalso).noDisponible = true;
    const r = await almacen().sincronizar();
    expect(r.borrados).toBe(0);
    expect(destino.paginas.get("n1")).toBe(pagina);
    expect(destino.indice[0]).toMatchObject({
      id: "n1",
      estado: "no-disponible",
      pagina: true,
      version: "v1",
    });
    // Y al volver, se pone al día.
    delete (kb.nodos.get("n1") as NodoFalso).noDisponible;
    kb.poner("n1", "Uno", "uno, otra vez");
    await almacen().sincronizar();
    expect(destino.indice[0]).toMatchObject({ estado: "al-dia", version: "v2" });
  });

  it("un cuerpo truncado no se publica: queda la página de antes, el índice lo dice y la siguiente pasada lo intenta otra vez", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "uno");
    await almacen().sincronizar();
    const pagina = destino.paginas.get("n1");
    kb.poner("n1", "Uno", "uno, muy largo");
    (kb.nodos.get("n1") as NodoFalso).truncado = true;
    expect((await almacen().sincronizar()).errores).toBe(1);
    expect(destino.paginas.get("n1")).toBe(pagina);
    expect(destino.indice[0]).toMatchObject({ estado: "error", version: "v1", pagina: true });
    expect(destino.indice[0]?.motivo).toMatch(/truncado/);
    delete (kb.nodos.get("n1") as NodoFalso).truncado;
    kb.traidos = [];
    await almacen().sincronizar();
    expect(kb.traidos).toEqual(["n1"]);
    expect(destino.indice[0]).toMatchObject({ estado: "al-dia", version: "v2" });
  });

  it("si mae-org no puede componer o el nodo no se puede traer, lo dice y no publica nada nuevo", async () => {
    const { kb, destino, almacen } = montar("c1", (e) => {
      if (e.texto.includes("ROMPE")) throw new Error("roto");
      return componer(maeOrg, e);
    });
    kb.poner("n1", "Uno", "ROMPE");
    kb.poner("n2", "Dos", "dos");
    kb.fallaAlTraer.add("n2");
    expect((await almacen().sincronizar()).errores).toBe(2);
    expect(destino.paginas.size).toBe(0);
    expect(destino.indice.map((e) => [e.id, e.estado, e.pagina])).toEqual([
      ["n1", "error", false],
      ["n2", "error", false],
    ]);
    expect(destino.indice[0]?.motivo).toMatch(/mae-org no pudo componer: roto/);
    expect(destino.indice[1]?.motivo).toMatch(/no se pudo traer: no está/);
  });

  it("un nodo no disponible llega sin título: se queda el que tenía, y por eso no se recompone nada", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "Ver [[id:n2]].");
    kb.poner("n2", "Dos", "dos");
    await almacen().sincronizar();
    const pagina = destino.paginas.get("n1");
    (kb.nodos.get("n2") as NodoFalso).noDisponible = true;
    expect((await almacen().sincronizar()).compuestos).toBe(0);
    expect(destino.indice.find((e) => e.id === "n2")?.titulo).toBe("Dos");
    // Tampoco si llega con un título (el de la colección, que no vale: MAE).
    kb.tituloSiNoDisponible = "De la colección";
    expect((await almacen().sincronizar()).compuestos).toBe(0);
    expect(destino.indice.find((e) => e.id === "n2")?.titulo).toBe("Dos");
    expect(destino.paginas.get("n1")).toBe(pagina);
  });

  it("una página que no se puede escribir es un error de ese nodo: la pasada sigue y el índice lo dice", async () => {
    const kb = new KbFalsa();
    const destino = new DestinoMemoria();
    const escribir = destino.escribirPagina.bind(destino);
    destino.escribirPagina = (id, html) => {
      if (id === "malo") throw new Error("ENAMETOOLONG");
      escribir(id, html);
    };
    kb.poner("bueno", "Bueno", "bien");
    kb.poner("malo", "Malo", "mal");
    const r = await new Almacen({
      fuente: kb,
      destino,
      componer: (e) => componer(maeOrg, e),
      compositor: "c1",
    }).sincronizar();
    expect(r).toEqual({ compuestos: 1, borrados: 0, errores: 1 });
    expect(destino.indice.map((e) => [e.id, e.estado])).toEqual([
      ["bueno", "al-dia"],
      ["malo", "error"],
    ]);
    expect(destino.indice[1]?.motivo).toMatch(/no se pudo escribir la página: ENAMETOOLONG/);
  });

  it("dice cuándo acabó la última pasada completa, con sus cuentas (si el almacén se para, se ve)", async () => {
    const kb = new KbFalsa();
    const destino = new DestinoMemoria();
    kb.poner("n1", "Uno", "uno");
    await new Almacen({
      fuente: kb,
      destino,
      componer: (e) => componer(maeOrg, e),
      compositor: "c1",
      ahora: () => new Date("2026-11-09T12:00:00Z"),
    }).sincronizar();
    expect(destino.estado).toEqual({
      compuestos: 1,
      borrados: 0,
      errores: 0,
      nodos: 1,
      ultimaPasada: "2026-11-09T12:00:00.000Z",
    });
  });

  it("quita las páginas que el índice no nombra (de una pasada que se cortó)", async () => {
    const { kb, destino, almacen } = montar();
    destino.paginas.set("huerfana", "<p>vieja</p>");
    kb.poner("n1", "Uno", "uno");
    await almacen().sincronizar();
    expect([...destino.paginas.keys()]).toEqual(["n1"]);
  });

  it("guarda los avisos de mae-org de cada página", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "Año {{{time(%Y)}}}.");
    await almacen().sincronizar();
    expect(destino.indice[0]?.diagnosticos).toContain("macro_environment");
  });

  it("recorre todas las páginas de la lista en el orden del demonio, sin reordenar", async () => {
    const { kb, destino, almacen } = montar();
    // En bytes de UTF-8: "Ａ" (EF BC A1) va antes que "𝄞" (F0 9D 84 9E); JavaScript los ordena al revés.
    for (const id of ["𝄞", "Ａ", "a", "Z", "A"]) kb.poner(id, id, id);
    await almacen().sincronizar();
    expect(destino.indice.map((e) => e.id)).toEqual(["A", "Z", "a", "Ａ", "𝄞"]);
    expect(["𝄞", "Ａ"].sort()).toEqual(["𝄞", "Ａ"]);
  });

  it("una lista que no avanza es un error, no un bucle sin fin", async () => {
    // La fuente atascada corta ella misma a las 50 llamadas: sin la guarda del almacén, la prueba
    // cae con ese error (y no por quedarse sin memoria).
    let llamadas = 0;
    const atascada: FuenteKb = {
      listar: () => {
        if (++llamadas > 50) return Promise.reject(new Error("bucle sin fin"));
        return Promise.resolve({ nodes: [{ id: "n1", version: "v1" }], next_after: "n1" });
      },
      traer: () => Promise.reject(new Error("no")),
    };
    await expect(listarTodo(atascada)).rejects.toThrow(/no avanza/);
    expect(llamadas).toBe(2);
    // Y un ciclo de dos (a, b, a…), que no repite la anterior.
    let n = 0;
    const ciclo: FuenteKb = {
      listar: () => {
        if (++n > 50) return Promise.reject(new Error("bucle sin fin"));
        return Promise.resolve({ nodes: [], next_after: n % 2 === 1 ? "a" : "b" });
      },
      traer: () => Promise.reject(new Error("no")),
    };
    await expect(listarTodo(ciclo)).rejects.toThrow(/no avanza/);
  });

  it("un compositor nuevo recompone todo", async () => {
    const kb = new KbFalsa();
    const destino = new DestinoMemoria();
    kb.poner("n1", "Uno", "uno");
    const con = (c: string) =>
      new Almacen({ fuente: kb, destino, componer: (e) => componer(maeOrg, e), compositor: c });
    await con("c1").sincronizar();
    expect((await con("c1").sincronizar()).compuestos).toBe(0);
    expect((await con("c2").sincronizar()).compuestos).toBe(1);
    expect(destino.indice[0]?.compositor).toBe("c2");
  });

  it("desde cero da lo mismo que poco a poco (ADR-0002)", async () => {
    const { kb, destino, almacen } = montar();
    kb.poner("n1", "Uno", "Ver [[id:n2]].");
    kb.poner("n2", "Dos", "dos");
    await almacen().sincronizar();
    kb.poner("n2", "Dos bis", "dos, cambiado");
    kb.poner("n3", "Tres", "[[id:n1]]");
    await almacen().sincronizar();
    kb.nodos.delete("n1");
    // Un error y un nodo no disponible por el camino, que luego se arreglan.
    kb.poner("n4", "Cuatro", "cuatro");
    kb.fallaAlTraer.add("n4");
    (kb.nodos.get("n3") as NodoFalso).noDisponible = true;
    await almacen().sincronizar();
    kb.fallaAlTraer.clear();
    delete (kb.nodos.get("n3") as NodoFalso).noDisponible;
    await almacen().sincronizar();
    const deNuevo = new DestinoMemoria();
    await new Almacen({
      fuente: kb,
      destino: deNuevo,
      componer: (e) => componer(maeOrg, e),
      compositor: "c1",
    }).sincronizar();
    expect(deNuevo.indice).toEqual(destino.indice);
    expect([...deNuevo.paginas]).toEqual([...destino.paginas].sort(([a], [b]) => (a < b ? -1 : 1)));
  });
});

describe("la versión del compositor", () => {
  it("una muestra fija sale como cuando se fijó FORMATO_ALMACEN (si cambia la salida, súbase y póngase la huella nueva)", () => {
    const enlaces = mapaDeEnlaces([
      { id: "n2", titulo: "Dos" },
      { id: "a b/c", titulo: "Raro" },
      // Desde el formato 2: un nodo sin URL posible (src/mae-org/enlaces.ts, tieneUrl).
      { id: "..", titulo: "Dos puntos" },
    ]);
    const texto =
      "* Muestra :etiqueta:\nTexto con *negrita*, /cursiva/ y =código=.\n" +
      "Enlaces: [[id:n2]], [[id:a b/c][con descripción]], [[id:..]] y [[id:nada]].\n" +
      "| a | b |\n|---+---|\n| 1 | 2 |\n#+transclude: [[id:n2]]\n";
    const huella = createHash("sha256")
      .update(componer(maeOrg, { texto, enlaces }).html)
      .digest("hex");
    expect(`${String(FORMATO_ALMACEN)} ${huella}`).toBe(
      `${String(FORMATO_ALMACEN)} ${MUESTRAS[FORMATO_ALMACEN] ?? "(sin huella para este formato)"}`,
    );
    // Cada formato, una huella distinta: subir el número sin cambiar la salida, o volver a una
    // salida de antes con otro número, no pasa desapercibido.
    expect(new Set(Object.values(MUESTRAS)).size).toBe(Object.keys(MUESTRAS).length);
    expect(COMPOSITOR).toContain(`almacen:${String(FORMATO_ALMACEN)}`);
  });
});

describe("el almacén en ficheros", () => {
  // Se crea al empezar sus pruebas, no al recoger el fichero: si no corre ninguna (vitest related, un
  // filtro), no queda un directorio sin borrar.
  let dir = "";
  beforeAll(() => {
    // Su base puede no existir aún (un árbol recién sacado, sin .cache): mkdtemp no la crea.
    const base = process.env["TMPDIR"] ?? ".cache";
    mkdirSync(base, { recursive: true });
    dir = mkdtempSync(join(base, "almacen-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("el nombre de una página nunca sale del directorio, ni choca con otro", () => {
    const nombres = ["n1", "../fuera", "a/b", ".", "..", "a.b", "a%2Eb"].map(ficheroDePagina);
    for (const n of nombres) expect(n).not.toMatch(/[/\\]|^\.\.?(\.html)?$/);
    expect(new Set(nombres).size).toBe(nombres.length);
  });

  it("un identificador muy largo no pasa del largo de un nombre de fichero, y no choca", () => {
    const largo = "日".repeat(30);
    const otro = "日".repeat(31);
    for (const id of [largo, otro]) {
      expect(Buffer.byteLength(ficheroDePagina(id))).toBeLessThanOrEqual(255);
    }
    expect(ficheroDePagina(largo)).not.toBe(ficheroDePagina(otro));
    const d = new DestinoFicheros(dir);
    d.escribirPagina(largo, "<p>largo</p>");
    expect(readFileSync(join(dir, "paginas", ficheroDePagina(largo)), "utf8")).toBe("<p>largo</p>");
  });

  it("reescribir una página la cambia de golpe (otro fichero, renombrado), y lo que quedó a medias se quita al empezar", () => {
    const d = new DestinoFicheros(dir);
    d.escribirPagina("n1", "uno");
    const ruta = join(dir, "paginas", ficheroDePagina("n1"));
    const antes = statSync(ruta).ino;
    d.escribirPagina("n1", "uno bis");
    expect(statSync(ruta).ino).not.toBe(antes);
    // Uno de un proceso que no existe (por encima del pid más alto que da el núcleo: nunca está
    // vivo, sin depender de si otro reusa un pid), uno de este proceso (vivo) y uno del 1 (vivo,
    // pero de otro usuario: EPERM).
    const muerto = Number(readFileSync("/proc/sys/kernel/pid_max", "utf8")) + 1;
    const vivos = [`y.html.${String(process.pid)}.nuevo`, "z.html.1.nuevo"].sort();
    writeFileSync(join(dir, "paginas", `x.html.${String(muerto)}.nuevo`), "a medias");
    for (const f of vivos) writeFileSync(join(dir, "paginas", f), "escribiéndose");
    new DestinoFicheros(dir);
    expect(
      readdirSync(join(dir, "paginas"))
        .filter((f) => f.endsWith(".nuevo"))
        .sort(),
    ).toEqual(vivos);
    for (const f of vivos) rmSync(join(dir, "paginas", f));
  });

  it("escribe, lee el índice que escribió, borra, y no deja ficheros a medias", () => {
    const d = new DestinoFicheros(dir);
    d.escribirPagina("../x", "<p>x</p>");
    d.escribirIndice([
      {
        id: "../x",
        titulo: "X",
        version: "v1",
        compositor: "c",
        estado: "al-dia",
        diagnosticos: [],
        pagina: true,
      },
    ]);
    expect(readFileSync(join(dir, "paginas", ficheroDePagina("../x")), "utf8")).toBe("<p>x</p>");
    expect(d.leerIndice().get("../x")?.version).toBe("v1");
    d.podar(new Set());
    expect(readdirSync(join(dir, "paginas"))).toEqual([]);
    expect(readdirSync(dir).filter((f) => f.endsWith(".nuevo"))).toEqual([]);
  });
});

describe("la fuente sobre el demonio", () => {
  const con = (respuesta: unknown) =>
    new FuenteMae({ pedir: () => Promise.resolve(respuesta) }, "kb1");
  it("lo que no tiene la forma que debe es un error, no un nodo a medias", async () => {
    await expect(con({}).listar(undefined)).rejects.toThrow(/sin nodes/);
    await expect(
      con({ nodes: [{ id: "n1" }], next_after: null }).listar(undefined),
    ).rejects.toThrow(/sin versión/);
    await expect(con({ nodes: [], next_after: 3 }).listar(undefined)).rejects.toThrow(/next_after/);
    await expect(con({ version: "v1" }).traer("n1")).rejects.toThrow(/sin cuerpo/);
    await expect(
      con({ nodes: [{ version: "v1" }], next_after: null }).listar(undefined),
    ).rejects.toThrow(/sin id/);
    // Sin decir si está truncado, no se da por entero.
    await expect(con({ version: "v1", body: "x" }).traer("n1")).rejects.toThrow(/body_truncated/);
  });
  it("un nodo no disponible llega sin versión, y se acepta", async () => {
    const p = await con({
      nodes: [{ id: "n1", unavailable: true, title: "T" }],
      next_after: null,
    }).listar(undefined);
    expect(p.nodes).toEqual([{ id: "n1", title: "T", unavailable: true }]);
  });
  it("pide la página siguiente con after, y el cuerpo truncado se dice", async () => {
    const pedidas: unknown[] = [];
    const f = new FuenteMae(
      {
        pedir: (m: string, p: unknown) => {
          pedidas.push([m, p]);
          return Promise.resolve(
            m === "kb/query.list"
              ? { nodes: [], next_after: null }
              : { version: "v1", body: "x", body_truncated: true },
          );
        },
      },
      "kb1",
    );
    await f.listar("n9");
    expect(await f.traer("n1")).toEqual({ version: "v1", body: "x", body_truncated: true });
    expect(pedidas[0]).toEqual(["kb/query.list", { kb_id: "kb1", limit: 200, after: "n9" }]);
    expect(pedidas[1]).toEqual(["kb/query.get", { kb_id: "kb1", node_id: "n1" }]);
  });
});
