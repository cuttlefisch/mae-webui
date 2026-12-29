// SPDX-License-Identifier: GPL-3.0-or-later
// ADR-0022, punto 5: ninguna pantalla de lectura mezcla idiomas. Todo texto que se ve sale de
// un catálogo, en el idioma de la interfaz.
//
// Dos comprobaciones, sin navegador (el nivel más barato que lo ve):
// 1. En cada módulo de las pantallas de lectura (READER_SCREENS), ninguna frase escrita en el código
//    fuera de un catálogo. Una frase es un literal con dos palabras seguidas. No cuentan:
//    - un catálogo: un objeto con `en` y `es`, y las constantes que su `es` usa;
//    - el mensaje de un error que se construye (`new X(…)`, `super(…)`): es diagnóstico, no pantalla;
//    - la consola y las importaciones.
// 2. Los textos fijos de la sesión (que el trabajador compartido da en español, sin saber el idioma de
//    la pantalla) se dicen en inglés en la pantalla (detalleEnIdioma).
//
// La lista es la de las pantallas de lectura, no una lista de excepciones: un módulo nuevo de lectura
// se añade aquí.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { detalleEnIdioma } from "../../src/editor/estado-conexion.ts";
import {
  MENSAJE_FUERA,
  MENSAJE_SIN_SEGUNDO_FACTOR,
  MENSAJE_TERMINADA,
} from "../../src/editor/oidc.ts";
import { MENSAJE_SIN_SERVIDOR } from "../../src/editor/sesion-servidor.ts";

const ROOT = join(import.meta.dirname, "..", "..");

/** The modules that draw what a reader sees: the shell, the header, the views a reader opens. */
export const READER_SCREENS = [
  "src/componentes/marco.ts",
  "src/editor/app.ts",
  "src/editor/buscar.ts",
  "src/editor/cabecera.ts",
  "src/editor/columna-izquierda.ts",
  "src/editor/estado-conexion.ts",
  "src/editor/meta-pagina.ts",
  "src/editor/modo-lector.ts",
  "src/editor/parametros.ts",
  "src/editor/published-view.ts",
  "src/editor/retirada.ts",
  "src/editor/selector-idioma.ts",
  "src/editor/sesion.ts",
  "src/editor/vista-historial.ts",
  "src/editor/vista-indice.ts",
  "src/editor/vista-lectura.ts",
  "src/editor/vista-nodo.ts",
  "src/editor/vista-plantas.ts",
  "src/editor/vista-publicada.ts",
  "src/editor/vista-solo-lectura.ts",
] as const;

/** Attributes and properties whose value is a list of tokens, never text a reader sees. */
const TOKEN_ATTRIBUTES = new Set(["class", "rel"]);
const TOKEN_PROPERTIES = new Set(["className", "rel"]);

/** Two words in a row (`\s` takes the no-break space too): prose, not an id, a class or a state. */
const PROSE = /\p{L}{2,}\s+\p{L}{2,}/u;

type Lit =
  | ts.StringLiteral
  | ts.NoSubstitutionTemplateLiteral
  | ts.TemplateHead
  | ts.TemplateMiddle
  | ts.TemplateTail;

const isLit = (n: ts.Node): n is Lit =>
  ts.isStringLiteral(n) ||
  ts.isNoSubstitutionTemplateLiteral(n) ||
  ts.isTemplateHead(n) ||
  ts.isTemplateMiddle(n) ||
  ts.isTemplateTail(n);

const propName = (p: ts.ObjectLiteralElementLike): string | undefined =>
  p.name !== undefined && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
    ? p.name.text
    : undefined;

/** An object with both languages: `{ en: …, es: … }`. */
function isCatalogue(n: ts.Node): n is ts.ObjectLiteralExpression {
  if (!ts.isObjectLiteralExpression(n)) return false;
  const names = new Set(n.properties.map(propName));
  return names.has("en") && names.has("es");
}

/** The identifiers a catalogue's Spanish branch uses: constants that are catalogue text. */
function spanishBranchNames(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const collect = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) out.add(n.text);
    ts.forEachChild(n, collect);
  };
  const visit = (n: ts.Node): void => {
    if (isCatalogue(n)) for (const p of n.properties) if (propName(p) === "es") collect(p);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Whether a literal is not screen text: catalogue, diagnostic, console, import or a type. */
function exempt(n: Lit, catalogueConsts: Set<string>): boolean {
  for (let a: ts.Node = n.parent; !ts.isSourceFile(a); a = a.parent) {
    if (isCatalogue(a)) return true;
    if (ts.isImportDeclaration(a) || ts.isExportDeclaration(a) || ts.isLiteralTypeNode(a))
      return true;
    if (ts.isNewExpression(a)) return true;
    if (ts.isCallExpression(a)) {
      const callee = a.expression.getText();
      if (callee === "super" || callee.startsWith("console.")) return true;
      // setAttribute("class" | "rel", …): tokens, not text
      const first = a.arguments[0];
      if (
        callee.endsWith(".setAttribute") &&
        first !== undefined &&
        ts.isStringLiteral(first) &&
        TOKEN_ATTRIBUTES.has(first.text)
      )
        return true;
    }
    // el.className = "…", a.rel = "…": tokens, not text
    if (
      ts.isBinaryExpression(a) &&
      a.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(a.left) &&
      TOKEN_PROPERTIES.has(a.left.name.text)
    )
      return true;
    if (ts.isVariableDeclaration(a) && ts.isIdentifier(a.name) && catalogueConsts.has(a.name.text))
      return true;
  }
  return false;
}

/** Each prose literal written outside a catalogue, as «file:line: text». */
export function screenProse(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const catalogueConsts = spanishBranchNames(sf);
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (isLit(n) && PROSE.test(n.text) && !exempt(n, catalogueConsts)) {
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
      out.push(`${file}:${String(line)}: ${n.text}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe("las pantallas de lectura, sin textos fuera de un catálogo", () => {
  it("la comprobación ve una frase escrita a mano, y no ve un catálogo ni un diagnóstico", () => {
    const src = [
      'const T = { en: { a: "Read this page" }, es: { a: "Lee esta página" } };',
      'export const FIXED = "Solo la versión publicada";',
      "const C = { en: { s: 'Published only' }, es: { s: FIXED } };",
      'el.textContent = "Leyendo el historial…";',
      'b.setAttribute("aria-label", `Restaurar la versión ${n}`);',
      'throw new Error("kb/join sin estado de la colección");',
      'console.warn("algo no fue bien");',
      'q.querySelector("#vista");',
      'b.className = "boton-texto version-restaurar";',
      'a.rel = "noopener noreferrer";',
      'b.title = "boton texto";',
    ].join("\n");
    expect(screenProse("x.ts", src)).toEqual([
      "x.ts:4: Leyendo el historial…",
      "x.ts:5: Restaurar la versión ",
      "x.ts:11: boton texto",
    ]);
  });

  it.each(READER_SCREENS)("%s: todo texto a la vista sale de un catálogo", (file) => {
    expect(screenProse(file, readFileSync(join(ROOT, file), "utf8"))).toEqual([]);
  });

  it("los textos fijos de la sesión se dicen en inglés en la pantalla", () => {
    for (const m of [
      MENSAJE_FUERA,
      MENSAJE_TERMINADA,
      MENSAJE_SIN_SEGUNDO_FACTOR,
      MENSAJE_SIN_SERVIDOR,
    ]) {
      const en = detalleEnIdioma(m, "en");
      expect(en, m).not.toBe(m);
      expect(PROSE.test(en), m).toBe(true);
      expect(detalleEnIdioma(m, "es"), m).toBe(m);
    }
  });
});
