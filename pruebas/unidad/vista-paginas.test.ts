// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que se dice al crear o borrar una página cuando MAE lo niega (vista-paginas.ts): por su kind,
// nunca por su texto; en los dos idiomas. La papelera (ADR-125 de MAE): in_bin y purged.
import { describe, expect, it } from "vitest";
import { ErrorDeLectura } from "../../src/editor/pestana.ts";
import { CONTROLS_TEXT } from "../../src/editor/textos-controles.ts";
import { textoDeNegativaPagina } from "../../src/editor/vista-paginas.ts";

describe("textoDeNegativaPagina", () => {
  for (const idioma of ["es", "en"] as const) {
    const t = CONTROLS_TEXT[idioma].pageRefusals;
    it(`${idioma}: cada kind que da MAE, con su texto`, () => {
      const casos: [string, string][] = [
        ["role_forbidden", t.role_forbidden],
        ["invalid_transition", t.invalid_transition],
        ["signature_required", t.signature],
        ["signature_invalid", t.signature],
        ["epoch_fenced", t.epoch_fenced],
        ["in_bin", t.in_bin],
        ["purged", t.purged],
        ["kb_read_only", t.kb_read_only],
      ];
      for (const [kind, texto] of casos) {
        expect(textoDeNegativaPagina(new ErrorDeLectura("node is in the bin", kind), t), kind).toBe(
          texto,
        );
      }
      // Cada kind, un texto distinto (salvo las dos de la firma, que se dicen igual).
      expect(new Set(casos.map(([, x]) => x)).size).toBe(casos.length - 1);
    });

    it(`${idioma}: decide el kind, no el texto; sin kind conocido, lo que dijo MAE`, () => {
      expect(textoDeNegativaPagina(new ErrorDeLectura("in_bin", "otra_cosa"), t)).toBe(
        t.failed("in_bin"),
      );
      expect(textoDeNegativaPagina(new ErrorDeLectura("node is in the bin"), t)).toBe(
        t.failed("node is in the bin"),
      );
      // La clave sin abrir (mae-web, «key_not_open»): por su kind; su texto de antes ya no decide.
      expect(textoDeNegativaPagina(new ErrorDeLectura("cualquier texto", "key_not_open"), t)).toBe(
        t.openKey,
      );
      expect(textoDeNegativaPagina(new ErrorDeLectura("abre tu clave: va firmado"), t)).toBe(
        t.failed("abre tu clave: va firmado"),
      );
    });
  }

  it("el diálogo de borrar dice que va a la papelera, en los dos idiomas", () => {
    expect(CONTROLS_TEXT.es.deletePage.leaves.after).toMatch(/papelera/);
    expect(CONTROLS_TEXT.en.deletePage.leaves.after).toMatch(/\bbin\b/);
  });
});
