// SPDX-License-Identifier: GPL-3.0-or-later
// El literal de XPath de pruebas/paridad/regiones.ts: cualquier nombre de región, con comillas
// simples, dobles o las dos.
import { describe, expect, it } from "vitest";
import { literalXpath } from "../paridad/regiones.ts";

describe("literalXpath", () => {
  it("sin comillas simples, entre simples; sin dobles, entre dobles", () => {
    expect(literalXpath("Links to this page")).toBe("'Links to this page'");
    expect(literalXpath("It's here")).toBe(`"It's here"`);
  });
  it("con las dos, concat() de los trozos", () => {
    expect(literalXpath(`a'b"c`)).toBe(`concat('a', "'", 'b"c')`);
    expect(literalXpath(`'x"`)).toBe(`concat('', "'", 'x"')`);
  });
});
