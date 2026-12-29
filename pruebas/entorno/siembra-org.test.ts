// SPDX-License-Identifier: GPL-3.0-or-later
// La siembra de MAE (DAEMON_ADMIN §7b) contra el demonio de verdad, con los vectores de
// org-literal-v1 compartidos con MAE (pruebas/datos/org-literal-v1.json). Solo con
// MAE_WEB_SIEMBRA_ORG=1 (npm run test:siembra): scripts/entorno.sh pruebas siembra, aplica y deja en
// MAE_WEB_SIEMBRA_DIR lo que dijo cada paso; aquí, el plan y que aplicar otra vez no escribe nada. La
// vuelta (exportar y comparar con N(F), byte a byte) la hace entorno.sh después, con el demonio
// parado. Y el lector, que entorno.sh da de alta como viewer (kb member, MAE #887, 0.14.150), la lee
// con kb/query.list y get: cada nodo, compuesto con sus campos, es N(F) de su vector. Y editor-a,
// editora: cambia títulos, campos y cuerpos con el editor de verdad (por C), y la vuelta comprueba lo que
// exporta MAE de esos nodos contra lo esperado (cambios.json), sacado de N(F) a mano.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { collab, getSyncedVersion, sendableUpdates } from "@codemirror/collab";
import { EditorState } from "@codemirror/state";
import { afterAll, describe, expect, it } from "vitest";
import { abrirComo } from "../../desarrollo/entorno.ts";
import { arrancarPasarela } from "../../desarrollo/pasarela-c.ts";
import { rutaDeVector } from "../../desarrollo/repo-org-literal.ts";
import { CampoInvalido } from "../../src/editor/campos.ts";
import type { NodoCompartido } from "../../src/editor/nodo.ts";
import { ProveedorMae } from "../../src/editor/proveedor.ts";
import { textoOrgLiteral } from "../../src/lector/org-literal.ts";
import { conectarPorC, fuenteDe } from "../comun/c-node.ts";

const dir = process.env["MAE_WEB_SIEMBRA_DIR"];

interface Vector {
  canonico: boolean;
  n: string;
  campos: { properties: Record<string, string> };
}
const vectores = (
  JSON.parse(readFileSync(new URL("../datos/org-literal-v1.json", import.meta.url), "utf-8")) as {
    vectores: Vector[];
  }
).vectores;

describe.skipIf(!dir)("la siembra de MAE con los vectores de org-literal-v1", () => {
  const leer = (f: string) => readFileSync(join(dir ?? "", f), "utf-8");

  it("el plan en seco: sin rechazos, un nodo por vector, y no canónicos los que lo son", () => {
    const plan = JSON.parse(leer("plan.json")) as {
      ok: boolean;
      refusals: unknown[];
      counts: { nodes: number; non_canonical: number };
      non_canonical: { path: string }[];
    };
    expect(plan.ok).toBe(true);
    expect(plan.refusals).toEqual([]);
    expect(plan.counts.nodes).toBe(vectores.length);
    expect(plan.non_canonical.map((x) => x.path).sort()).toEqual(
      vectores.flatMap((v, i) => (v.canonico ? [] : [rutaDeVector(i)])).sort(),
    );
  });

  it("aplicar otra vez el mismo plan no escribe nada", () => {
    expect(leer("aplicar-otra-vez.txt")).toMatch(/already applied/);
  });

  it("el lector, viewer, lee la KB sembrada: cada nodo, compuesto con sus campos, es N(F) de su vector; y no escribe", async () => {
    const lector = await abrirComo("lector");
    try {
      const lista = (await lector.pedir("kb/query.list", { kb_id: "org-literal", limit: 100 })) as {
        nodes: { id: string; unavailable?: boolean }[];
      };
      expect(lista.nodes).toHaveLength(vectores.length);
      const porId = new Map(vectores.map((v) => [v.campos.properties["ID"], v]));
      const vistos = new Set<string>();
      for (const { id, unavailable } of lista.nodes) {
        expect(unavailable, id).toBeUndefined();
        const g = (await lector.pedir("kb/query.get", { kb_id: "org-literal", node_id: id })) as {
          properties: Record<string, string>;
          property_order: string[];
          org_header: { has_title_line: boolean; has_filetags_line: boolean };
          title: string;
          tags: string[];
          body: string;
          body_truncated: boolean;
        };
        const v = porId.get(g.properties["ID"]);
        expect(v, `${id}: su ID no es de ningún vector`).toBeDefined();
        expect(g.body_truncated, id).toBe(false);
        const texto = textoOrgLiteral(
          {
            properties: g.properties,
            property_order: g.property_order,
            title: g.title,
            has_title_line: g.org_header.has_title_line,
            tags: g.tags,
            has_filetags_line: g.org_header.has_filetags_line,
          },
          g.body,
        );
        expect(texto, id).toBe(v?.n);
        vistos.add(g.properties["ID"] ?? "");
      }
      expect(vistos.size).toBe(vectores.length);
      // Viewer: escribir no.
      await expect(
        lector.pedir("kb/node_update", {
          kb_id: "org-literal",
          node_id: lista.nodes[0]?.id,
          update: "AAA=",
        }),
      ).rejects.toThrow(/role 'viewer' may not Edit/);
    } finally {
      lector.cerrar();
    }
  });

  /**
   * Lo que editor-a cambia con el editor de verdad, y lo que tiene que exportar MAE de cada fichero
   * cambiado: N(F) del vector, con cada cambio puesto a mano (sin el compositor del lector). Se
   * escribe en cambios.json al final, para la vuelta de entorno.sh.
   */
  const esperados = new Map<string, string>();
  const esperar = (i: number, f: (texto: string) => string) => {
    const ruta = rutaDeVector(i);
    const antes = esperados.get(ruta) ?? vectores[i]?.n ?? "";
    const despues = f(antes);
    expect(despues, `${ruta}: el cambio esperado no cambia nada`).not.toBe(antes);
    esperados.set(ruta, despues);
  };
  afterAll(() => {
    if (esperados.size > 0)
      writeFileSync(join(dir ?? "", "cambios.json"), JSON.stringify(Object.fromEntries(esperados)));
  });

  /** Un proveedor de editor-a por C (la pasarela de Vite, como el SharedWorker), y el nodo de cada
   * vector (por su ID). */
  async function conEditor(
    f: (abrir: (i: number) => Promise<NodoCompartido>) => Promise<NodoCompartido[]>,
  ): Promise<void> {
    const pasarela = await arrancarPasarela({});
    const p = new ProveedorMae({
      kb: "org-literal",
      conectar: () => conectarPorC({ puerto: pasarela.puerto, fuente: fuenteDe("editor-a") }),
      espera: () => 100,
    });
    try {
      const lector = await abrirComo("lector");
      const nodoDe = new Map<string, string>();
      try {
        const lista = (await lector.pedir("kb/query.list", {
          kb_id: "org-literal",
          limit: 100,
        })) as { nodes: { id: string }[] };
        for (const { id } of lista.nodes) {
          const g = (await lector.pedir("kb/query.get", { kb_id: "org-literal", node_id: id })) as {
            properties: Record<string, string>;
          };
          nodoDe.set(g.properties["ID"] ?? "", id);
        }
      } finally {
        lector.cerrar();
      }
      const nodos = await f(async (i) => {
        const id = nodoDe.get(vectores[i]?.campos.properties["ID"] ?? "");
        if (!id) throw new Error(`sin nodo para ${rutaDeVector(i)}`);
        return p.abrirNodo(id);
      });
      const fin = Date.now() + 15_000;
      while (nodos.some((n) => n.hayPendiente) || p.estado !== "en-linea") {
        if (Date.now() > fin) throw new Error("no llegó a tiempo");
        await new Promise((r) => setTimeout(r, 50));
      }
      // Un invalid_field del demonio pararía el nodo.
      for (const n of nodos) expect(n.bloqueado).toBeUndefined();
    } finally {
      p.cerrar();
      await pasarela.cerrar();
    }
  }

  it("editor-a cambia el título de un nodo con línea de título y de uno sin ella; el editor no deja nada mal tipado ni se para", async () => {
    await conEditor(async (abrir) => {
      // v01, con línea de título; v04, sin ella (y sin cuerpo): pasa a tenerla, debajo de :END:.
      const v01 = await abrir(0);
      expect(v01.campos.titulo).toBe("Camión del año");
      v01.ponerTitulo("Camión del año", "Camión del año 𝄞 pasado");
      esperar(0, (t) =>
        t.replace("\n#+title: Camión del año\n", "\n#+title: Camión del año 𝄞 pasado\n"),
      );
      const v04 = await abrir(3);
      expect(v04.campos.titulo).toBe("");
      expect(vectores[3]?.n).not.toContain("#+title:");
      v04.ponerTitulo("", "Nota nueva");
      esperar(3, (t) => t.replace(":END:\n", ":END:\n#+title: Nota nueva\n"));
      return [v01, v04];
    });
  });

  it("editor-a pone y quita etiquetas y alias: las etiquetas en #+filetags: (con su línea si no la había) y los alias en :ROAM_ALIASES:", async () => {
    await conEditor(async (abrir) => {
      // v01: quita «a» de :a:b:, y un alias (la clave es nueva: al final del cajón).
      const v01 = await abrir(0);
      expect(v01.campos.etiquetas).toEqual(["a", "b"]);
      v01.cambiarConjunto("etiquetas", "quitar", "a");
      v01.cambiarConjunto("alias", "poner", "Año pasado");
      esperar(0, (t) =>
        t
          .replace("\n#+filetags: :a:b:\n", "\n#+filetags: :b:\n")
          .replace(":KIND: nota\n:END:\n", ':KIND: nota\n:ROAM_ALIASES: "Año pasado"\n:END:\n'),
      );
      // v03: tiene :ROAM_ALIASES: vacía; el alias va ahí.
      const v03 = await abrir(2);
      expect(v03.campos.alias).toEqual([]);
      v03.cambiarConjunto("alias", "poner", "uno");
      esperar(2, (t) => t.replace(":ROAM_ALIASES:\n", ":ROAM_ALIASES: uno\n"));
      // v04: sin línea de etiquetas; la primera la pone, detrás del título.
      const v04 = await abrir(3);
      v04.cambiarConjunto("etiquetas", "poner", "nueva");
      esperar(3, (t) =>
        t.replace("#+title: Nota nueva\n", "#+title: Nota nueva\n#+filetags: :nueva:\n"),
      );
      return [v01, v03, v04];
    });
  });

  it("editor-a pone, cambia y quita propiedades: cada clave nueva al final del cajón, tal cual se escribe; las de MAE no se tocan", async () => {
    await conEditor(async (abrir) => {
      // v02: una con espacios de más (se guardan sin ellos) y una vacía (=:Nota:=).
      const v02 = await abrir(1);
      expect(v02.campos.propiedades.map((p) => [p.clave, p.deMae])).toEqual([["ID", true]]);
      v02.ponerPropiedad("Color", "  rojo\t");
      v02.ponerPropiedad("Nota", "");
      esperar(1, (t) =>
        t.replace(
          ":ID: 0f000000-0000-4000-8000-000000000102\n:END:\n",
          ":ID: 0f000000-0000-4000-8000-000000000102\n:Color: rojo\n:Nota:\n:END:\n",
        ),
      );
      // v05: dos nuevas; se quita una (y su sitio en el orden) y se cambia la otra.
      const v05 = await abrir(4);
      v05.ponerPropiedad("A", "1");
      v05.ponerPropiedad("B", "2");
      v05.ponerPropiedad("A", null);
      v05.ponerPropiedad("B", "3");
      esperar(4, (t) =>
        t.replace(
          ":ID: 0f000000-0000-4000-8000-000000000105\n:END:\n",
          ":ID: 0f000000-0000-4000-8000-000000000105\n:B: 3\n:END:\n",
        ),
      );
      // Las de MAE: ni ID ni KIND.
      const v01 = await abrir(0);
      expect(() => {
        v01.ponerPropiedad("KIND", "otra");
      }).toThrow(CampoInvalido);
      expect(() => {
        v01.ponerPropiedad("ID", null);
      }).toThrow(CampoInvalido);
      return [v02, v05, v01];
    });
  });

  /** Cambia el cuerpo de un nodo como una pestaña: un CodeMirror con collab, y lo empuja. */
  function cambiarCuerpo(n: NodoCompartido, busca: string, pon: string): void {
    const doc = n.autoridad.texto;
    const desde = doc.indexOf(busca);
    expect(desde, `«${busca}» en el cuerpo`).toBeGreaterThanOrEqual(0);
    const estado = EditorState.create({
      doc,
      extensions: [
        collab({ startVersion: n.autoridad.version, clientID: "vuelta" }),
        EditorState.lineSeparator.of("\n"),
      ],
    }).update({ changes: { from: desde, to: desde + busca.length, insert: pon } }).state;
    n.empujar(getSyncedVersion(estado), sendableUpdates(estado));
    expect(n.autoridad.texto).toBe(doc.replace(busca, () => pon));
  }

  it("editor-a cambia el cuerpo (una sección nueva con enlace, tabla, bloque y caracteres de fuera del BMP; y un texto sin salto final): al exportar sale ese texto, byte a byte, y nada más cambia", async () => {
    await conEditor(async (abrir) => {
      // v01: se sustituye un párrafo por texto, una sección con lo que se escribe de verdad, y nada más.
      const v01 = await abrir(0);
      const nuevo = [
        "Texto cambiado.",
        "",
        "** Una sección nueva 𝄞",
        "Un [[id:0f000000-0000-4000-8000-000000000102][enlace]] y *negrita*.  ",
        "",
        "| a | ñ |",
        "|---+---|",
        "| 1 | € |",
        "",
        "#+begin_src sh",
        "\techo 'con tabulador' $HOME $& $1",
        "#+end_src",
      ].join("\n");
      cambiarCuerpo(v01, "Texto.", nuevo);
      esperar(0, (t) => t.replace("* Ñandú\nTexto.\n", () => `* Ñandú\n${nuevo}\n`));
      // v02: sin salto de línea al final, y así tiene que seguir.
      const v02 = await abrir(1);
      cambiarCuerpo(v02, "😀", "😀, y más");
      esperar(1, (t) => t.replace(/😀$/u, "😀, y más"));
      return [v01, v02];
    });
  });

  it("en una KB org-literal-v1, el TODO y la prioridad no se pueden poner (no saldrían al exportar): el editor lo rechaza y no deja nada pendiente", async () => {
    await conEditor(async (abrir) => {
      const v02 = await abrir(1);
      expect(v02.campos.orgLiteral).toBe(true);
      expect(() => {
        v02.ponerMarca("todo", "TODO");
      }).toThrow(CampoInvalido);
      expect(() => {
        v02.ponerMarca("prioridad", "A");
      }).toThrow(CampoInvalido);
      expect(v02.hayPendiente).toBe(false);
      return [v02];
    });
  });
});
