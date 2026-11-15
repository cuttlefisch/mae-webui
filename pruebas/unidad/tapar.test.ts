// SPDX-License-Identifier: GPL-3.0-or-later
// pruebas/comun/tapar.ts: lo que las pruebas del transporte C escriben en un mensaje de fallo nunca
// lleva un token ni un ticket. Y, mirando el código, que las pruebas del entorno que hablan con /ws
// (las que importan desarrollo/ws.ts) no escriben una trama ni un cuerpo en un mensaje sin taparlo.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mostrar, tapar } from "../comun/tapar.ts";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
// Un JWT con la forma de los del demonio (sin firma de verdad: aquí solo cuenta la forma).
const JWT = `${b64({ alg: "EdDSA", typ: "JWT" })}.${b64({ sub: "SHA256:x", exp: 4e9 })}.${randomBytes(64).toString("base64url")}`;
const TICKET = randomBytes(32).toString("base64url");
const TRAMA = {
  jsonrpc: "2.0",
  id: 7,
  result: { token: JWT, ticket: TICKET, largo: randomBytes(48).toString("base64url") },
};

/** Ningún trozo de 12 caracteres de `secreto` en `s`. */
function sinTrozos(s: string, secreto: string) {
  for (let i = 0; i + 12 <= secreto.length; i += 6) {
    expect(s.includes(secreto.slice(i, i + 12)), `un trozo de ${String(i)}`).toBe(false);
  }
}

describe("tapar y mostrar", () => {
  it("un token y un ticket en una trama salen tapados", () => {
    expect(TICKET).toHaveLength(43);
    const s = tapar(JSON.stringify(TRAMA));
    sinTrozos(s, JWT);
    sinTrozos(s, TICKET);
    sinTrozos(s, TRAMA.result.largo);
    expect(s).toContain('"token":"<jwt>"');
    expect(s).toContain('"ticket":"<ticket>"');
    expect(s).toContain('"jsonrpc":"2.0"');
  });

  it("mostrar tapa un objeto, un texto tal cual, y tapa antes de cortar", () => {
    sinTrozos(mostrar(TRAMA), JWT);
    sinTrozos(mostrar(TRAMA), TICKET);
    expect(mostrar(`Bearer ${JWT}`)).toBe("Bearer <jwt>");
    expect(mostrar(undefined)).toBe("undefined");
    // Cortado en medio del token: si se cortara antes de tapar, quedaría su comienzo.
    const inicio = JSON.stringify({ t: JWT }).indexOf(JWT);
    const corte = mostrar({ t: JWT }, inicio + 30);
    expect(corte).toBe('{"t":"<jwt>"}'.slice(0, inicio + 30));
    sinTrozos(corte, JWT);
  });
});

describe("las pruebas del entorno que hablan con /ws", () => {
  const dir = new URL("../entorno/", import.meta.url);
  const ficheros = readdirSync(dir).filter(
    (f) =>
      f.endsWith(".test.ts") &&
      readFileSync(new URL(f, dir), "utf8").includes('from "../../desarrollo/ws.ts"'),
  );

  it("hay alguna (si no, lo de abajo no mira nada)", () => {
    expect(ficheros).toContain("c-guion.test.ts");
  });

  // Lo que puede llevar una credencial: una trama en JSON y el cuerpo de una respuesta (el de
  // POST /ws/ticket lleva el ticket). En un mensaje, solo a través de mostrar() o tapar(). Fuera de
  // un mensaje, solo donde no se escribe nada (las de abajo; la de las negativas se compara tal cual
  // y se escribe con mostrar()).
  const PERMITIDOS = [
    /const \[u, c, i\] = vistas\.map\(\(r\) => `\$\{r\.huella\}\\n\\n\$\{r\.cuerpo\}`\);/,
    /expect\(JSON\.stringify\(a\.cabeceras\)\.includes\(ticket\), "el ticket nunca vuelve"\)/,
    /awareness\(\d+, JSON\.stringify\(/,
    /Buffer\.from\(JSON\.stringify\(o\)\)/,
    // El cuerpo de la pregunta a kb/query.my_kbs: lo que se manda, sin credencial (el token va en la
    // cabecera), y no se escribe.
    /^\s*JSON\.stringify\(pregunta\),$/,
  ];
  it.each([["c-guion.test.ts"]])("%s no escribe una trama ni un cuerpo sin tapar", (f) => {
    expect(ficheros).toContain(f);
    const malas: string[] = [];
    readFileSync(new URL(f, dir), "utf8")
      .split("\n")
      .forEach((linea, i) => {
        const sinTapar = linea.replace(/(JSON\.parse|mostrar|tapar)\([\w.]*\.cuerpo\)/g, "");
        if (
          (/JSON\.stringify\(/.test(linea) || /\.cuerpo\b/.test(sinTapar)) &&
          !PERMITIDOS.some((p) => p.test(linea))
        ) {
          malas.push(`${String(i + 1)}: ${linea.trim()}`);
        }
      });
    expect(malas).toEqual([]);
  });
});
