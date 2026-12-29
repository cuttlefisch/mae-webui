// SPDX-License-Identifier: GPL-3.0-or-later
// El PDF de un documento (src/exportacion/pdf/pdf.ts): todo el estilo sale de la configuración; lo del
// documento va escapado (-M), nunca como LaTeX; TeX no ejecuta ni lee fuera; y las negativas. Con
// pandoc y xelatex en la máquina (la imagen del render), de punta a punta: los mismos bytes dos veces,
// y un título hostil sale como texto. Sin ellos, esa parte se salta (no es de la puerta).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkLog,
  checkTex,
  fillFurniture,
  housePackage,
  layout,
  MAX_OVERFULL_PT,
  pandocArgs,
  type PdfDocument,
  type RenderConfig,
  texEnv,
  XELATEX_ARGS,
} from "../../src/exportacion/pdf/pdf.ts";

const DIR = join(import.meta.dirname, "..", "..", "src", "exportacion", "pdf");
const POR_OMISION = JSON.parse(readFileSync(join(DIR, "estilo-por-omision.json"), "utf8")) as {
  profiles: RenderConfig["profiles"];
  defaultProfile: string;
  furniture: RenderConfig["furniture"];
};

const config = (fontsDir = "/usr/share/fonts/google-noto"): RenderConfig => ({
  template: { path: join(DIR, "plantilla.latex"), sha256: "x" },
  houseStyle: { path: join(DIR, "casa-por-omision.sty"), sha256: "x" },
  fontsDir,
  profiles: POR_OMISION.profiles,
  defaultProfile: POR_OMISION.defaultProfile,
  furniture: {
    ...POR_OMISION.furniture,
    headerLeft: "{code} · rev. {revision}",
    headerRight: "{classification}",
    footerLeft: { uncontrolled: "Uncontrolled copy. In force: {in_force_at}" },
  },
});

const doc = (o: Partial<PdfDocument> = {}): PdfDocument => ({
  title: "Backup procedure",
  fields: {
    code: "PR-7",
    revision: "3",
    classification: "Internal",
    in_force_at: "https://x/d/PR-7",
  },
  copy: "uncontrolled",
  language: "en",
  epoch: 1_765_670_400,
  ...o,
});

const metaOf = (args: string[]) => {
  const m: Record<string, string> = {};
  for (let i = 0; i < args.length; i++)
    if (args[i] === "-M") {
      const [k, ...v] = (args[i + 1] ?? "").split("=");
      m[k ?? ""] = v.join("=");
    }
  return m;
};
const varsOf = (args: string[]) =>
  args.flatMap((a, i) => (args[i - 1] === "-V" ? [a.split("=")[0] ?? ""] : []));

describe("todo el estilo, de la configuración", () => {
  it("los textos de cabecera y pie, de quien despliega, con los campos del documento", () => {
    const m = metaOf(pandocArgs(doc(), config(), { html: "a.html", tex: "a.tex" }));
    expect(m["header-left"]).toBe("PR-7 · rev. 3");
    expect(m["header-right"]).toBe("Internal");
    expect(m["footer-left"]).toBe("Uncontrolled copy. In force: https://x/d/PR-7");
    expect(m["draft-mark"]).toBeUndefined();
  });

  it("sin textos en la configuración, nada propio: solo el título (y la página, de la plantilla)", () => {
    const c: RenderConfig = { ...config() };
    delete c.furniture;
    const m = metaOf(pandocArgs(doc({ copy: "draft" }), c, { html: "a.html", tex: "a.tex" }));
    expect(m).toEqual({ title: "Backup procedure" });
  });

  it("la marca de borrador, por idioma, de la configuración; en otra copia, ninguna", () => {
    expect(
      metaOf(pandocArgs(doc({ copy: "draft", language: "es" }), config(), { html: "a", tex: "b" }))[
        "draft-mark"
      ],
    ).toBe("BORRADOR");
    expect(
      metaOf(pandocArgs(doc({ copy: "for-signature" }), config(), { html: "a", tex: "b" }))[
        "draft-mark"
      ],
    ).toBeUndefined();
  });

  it("un campo que no hay, vacío; uno con otro nombre, no se inventa", () => {
    expect(fillFurniture("{code}/{nada}/{title}", doc({ fields: {} }))).toBe("//Backup procedure");
    expect(fillFurniture("{constructor}", doc())).toBe("");
  });

  it("el perfil de página: el pedido o el de por omisión; uno que no existe o con otra forma, error", () => {
    expect(layout(doc(), config())).toEqual({ size: "11pt", geometry: "a4paper,margin=2cm" });
    expect(layout(doc({ profile: "sheet" }), config()).size).toBe("10pt");
    expect(() => layout(doc({ profile: "toString" }), config())).toThrow(/perfil/);
    const malo = {
      ...config(),
      profiles: { handout: { size: "11pt}\\input{x", geometry: "a4paper" } },
    };
    expect(() => layout(doc(), malo)).toThrow(/forma/);
    const geometriaMala = {
      ...config(),
      profiles: { handout: { size: "11pt", geometry: "a4paper]{geometry}\\input{x}%" } },
    };
    expect(() => layout(doc(), geometriaMala)).toThrow(/forma/);
  });

  it("la plantilla y el estilo, por su ruta; el paquete, por el nombre del fichero", () => {
    const a = pandocArgs(doc(), config(), { html: "a.html", tex: "a.tex" });
    expect(a).toContain(`--template=${join(DIR, "plantilla.latex")}`);
    expect(housePackage("/x/casa-por-omision.sty")).toBe("casa-por-omision");
    for (const p of ["/x/a b.sty", "/x/a.tex", "x/a.sty", "/x/{a}.sty"])
      expect(() => housePackage(p)).toThrow();
  });
});

describe("lo del documento, nunca como LaTeX", () => {
  it("el título y los textos van con -M (pandoc los escapa); con -V, solo lo del servidor", () => {
    const c = config();
    const conPie = { ...c, furniture: { ...c.furniture, footerLeft: { draft: "Draft {code}" } } };
    const a = pandocArgs(doc({ copy: "draft" }), conPie, { html: "a.html", tex: "a.tex" });
    expect(varsOf(a).sort()).toEqual(["draft", "fonts", "geometry", "language", "size", "style"]);
    const v = (d: PdfDocument) =>
      pandocArgs(d, config(), { html: "a", tex: "b" }).filter((x) => x.startsWith("language="));
    expect(v(doc({ language: "es" }))).toEqual(["language=spanish"]);
    expect(v(doc({ language: "en" }))).toEqual(["language=english"]);
    expect(Object.keys(metaOf(a)).sort()).toEqual([
      "draft-mark",
      "footer-left",
      "header-left",
      "header-right",
      "title",
    ]);
  });

  it("una carpeta de fuentes que no es una ruta simple: error", () => {
    expect(() => pandocArgs(doc(), config("/a}{b"), { html: "a", tex: "b" })).toThrow(/fuentes/);
  });

  it("TeX sin ejecutar ni leer ni escribir fuera; las fechas, las de la revisión", () => {
    expect(texEnv(1_765_670_400)).toMatchObject({
      SOURCE_DATE_EPOCH: "1765670400",
      FORCE_SOURCE_DATE: "1",
      shell_escape: "f",
      openin_any: "p",
      openout_any: "p",
    });
    expect(XELATEX_ARGS).toContain("-no-shell-escape");
    expect(() => texEnv(-1)).toThrow();
    expect(() => texEnv(1.5)).toThrow();
  });
});

describe("las negativas", () => {
  it("un marcador en lo que se imprime, salvo en un borrador (también con «{[}», como lo escribe pandoc)", () => {
    for (const t of ["a [TODO: x] b", "{[}REVISAR: y{]}", "[X1: z]"]) {
      expect(checkTex(t, false)).toHaveLength(1);
      expect(checkTex(t, true)).toEqual([]);
    }
    expect(checkTex("TODO: nada entre corchetes", false)).toEqual([]);
    expect(checkTex("[[id:x][y]] [todo: minúsculas] [A: una letra]", false)).toEqual([]);
  });

  it("una línea que se sale más de 3 pt; 3 pt justos, no", () => {
    const log = (pt: string) =>
      `mae-render-hyphenation:english\nOverfull \\hbox (${pt}pt too wide) in paragraph`;
    expect(checkLog(log("3.0"), "en")).toEqual([]);
    expect(checkLog(log("3.01"), "en")).toHaveLength(1);
    expect(checkLog(`${log("0.5")}\n${log("12.25")}`, "en")[0]).toMatch(/12\.3 pt/);
    expect(MAX_OVERFULL_PT).toBe(3);
  });

  it("las reglas de partición: el español con las del inglés (babel no avisa), o sin la línea de la plantilla, impide", () => {
    const con = (r: string) => `x\nmae-render-hyphenation:${r}\ny`;
    expect(checkLog(con("english"), "es")).toHaveLength(1);
    expect(checkLog(con("own"), "es")).toEqual([]);
    expect(checkLog(con("english"), "en")).toEqual([]);
    for (const l of ["es", "en"] as const) {
      expect(checkLog("sin la línea", l)).toHaveLength(1);
      expect(checkLog(con("otra"), l)).toHaveLength(1);
      // Una que vale y otra que no: impide.
      expect(checkLog(`${con("own")}\n${con("otra")}`, l)).toHaveLength(1);
    }
  });

  it("un enlace sin destino", () => {
    expect(checkTex("\\href{}{x}", false)).toHaveLength(1);
  });
});

const hay = (b: string) => spawnSync(b, ["--version"], { stdio: "ignore" }).status === 0;
const FUENTES = "/usr/share/fonts/google-noto";
const conMotor = hay("pandoc") && hay("xelatex");

describe.skipIf(!conMotor)("de punta a punta, con pandoc y xelatex de la máquina", () => {
  const html =
    "<section><h1>Purpose</h1><p>How backups are made and checked.</p>" +
    "<table><thead><tr><th>Role</th><th>Duty</th></tr></thead><tbody><tr><td>Operator</td><td>Runs it.</td></tr></tbody></table>" +
    '<pre class="org-src"><code class="language-bash">restic check</code></pre></section>';

  function build(
    d: PdfDocument,
    o: { html?: string; c?: RenderConfig; files?: Record<string, Buffer> } = {},
  ): { pdf: Buffer; tex: string; log: string } {
    const dir = mkdtempSync(join(tmpdir(), "mae-web-pdf-"));
    try {
      const c = o.c ?? config(FUENTES);
      writeFileSync(join(dir, "doc.html"), o.html ?? html);
      copyFileSync(c.houseStyle.path, join(dir, basename(c.houseStyle.path)));
      for (const [n, b] of Object.entries(o.files ?? {})) writeFileSync(join(dir, n), b);
      const p = spawnSync("pandoc", pandocArgs(d, c, { html: "doc.html", tex: "doc.tex" }), {
        cwd: dir,
        encoding: "utf8",
      });
      expect(p.status, p.stderr).toBe(0);
      for (let i = 0; i < 2; i++) {
        const x = spawnSync("xelatex", [...XELATEX_ARGS], {
          cwd: dir,
          env: { ...process.env, ...texEnv(d.epoch) },
          encoding: "utf8",
          timeout: 120_000,
        });
        expect(x.status, readFileSync(join(dir, "doc.log"), "utf8").slice(-800)).toBe(0);
      }
      return {
        pdf: readFileSync(join(dir, "doc.pdf")),
        tex: readFileSync(join(dir, "doc.tex"), "utf8"),
        log: readFileSync(join(dir, "doc.log"), "utf8"),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

  it("los mismos bytes dos veces, un PDF de verdad, y sin negativas", () => {
    const a = build(doc());
    const b = build(doc());
    expect(a.pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(a.pdf.length).toBeGreaterThan(5_000);
    expect(sha(a.pdf)).toBe(sha(b.pdf));
    expect([...checkTex(a.tex, false), ...checkLog(a.log, "en")]).toEqual([]);
  }, 300_000);

  it("en español: con sus reglas de partición (la línea de la plantilla lo dice), y sin negativas", () => {
    const r = build(doc({ language: "es" }));
    expect(r.log).toMatch(/^mae-render-hyphenation:own$/m);
    expect([...checkTex(r.tex, false), ...checkLog(r.log, "es")]).toEqual([]);
    // Y en inglés, las del inglés, que son las suyas.
    expect(build(doc()).log).toMatch(/^mae-render-hyphenation:english$/m);
  }, 300_000);

  it("la plantilla sola lleva lo que escribe pandoc: con un estilo vacío, una imagen y una tabla compilan", () => {
    const estilo = mkdtempSync(join(tmpdir(), "mae-web-estilo-"));
    try {
      writeFileSync(join(estilo, "vacio.sty"), "\\ProvidesPackage{vacio}\n");
      const c = {
        ...config(FUENTES),
        houseStyle: { path: join(estilo, "vacio.sty"), sha256: "x" },
      };
      // Una imagen de 1×1 (PNG) junto al documento, y una tabla: \pandocbounded y longtable.
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      );
      const r = build(doc(), {
        c,
        html: `${html}<p><img src="foto.png" alt="foto"></p>`,
        files: { "foto.png": png },
      });
      expect(r.tex).toContain("\\pandocbounded{\\includegraphics");
      expect(r.tex).toContain("\\begin{longtable}");
      expect(r.pdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(checkLog(r.log, "en")).toEqual([]);
    } finally {
      rmSync(estilo, { recursive: true, force: true });
    }
  }, 300_000);

  it("un título hostil sale como texto: ni lee un fichero ni cambia el documento", () => {
    const r = build(doc({ title: "\\input{/etc/hostname} $x$ \\def\\a{b}" }));
    expect(r.tex).toContain("\\textbackslash input");
    expect(r.tex).not.toMatch(/(?<!textbackslash )\\input\{\/etc\/hostname\}/);
  }, 300_000);
});
