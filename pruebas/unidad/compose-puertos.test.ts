// SPDX-License-Identifier: GPL-3.0-or-later
// Los puertos que publican los compose del entorno (desarrollo/compose*.yml): todos solo en el bucle
// local (127.0.0.1). Un puerto sin dirección, o con 0.0.0.0, lo abriría a la red de la máquina.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = new URL("../../desarrollo/", import.meta.url);
const ficheros = readdirSync(dir).filter((f) => /^compose.*\.ya?ml$/.test(f));

/** Las entradas de cada lista «ports:» de un compose, como se escribieron. */
function puertos(texto: string): string[] {
  const fuera: string[] = [];
  let sangria: number | undefined;
  for (const linea of texto.split("\n")) {
    if (/^\s*(#.*)?$/.test(linea)) continue;
    const n = linea.length - linea.trimStart().length;
    if (/^\s*ports:/.test(linea)) {
      sangria = n;
      continue;
    }
    if (sangria === undefined) continue;
    if (n <= sangria) {
      sangria = undefined;
      continue;
    }
    fuera.push(linea.trim());
  }
  return fuera;
}

describe("los puertos de los compose del entorno", () => {
  it("se miran todos, y el de base, el de las pruebas y el de authentik publican algo", () => {
    expect(ficheros.sort()).toEqual([
      "compose.authentik.yml",
      "compose.oidc.yml",
      "compose.pruebas.yml",
      "compose.siembra.yml",
      "compose.yml",
    ]);
    expect(puertos(readFileSync(new URL("compose.authentik.yml", dir), "utf8"))).toEqual([
      '- "127.0.0.1:${MAE_WEB_PUERTO_AUTHENTIK:-9476}:9000"',
    ]);
    expect(puertos(readFileSync(new URL("compose.yml", dir), "utf8"))).toHaveLength(2);
    expect(
      puertos(readFileSync(new URL("compose.pruebas.yml", dir), "utf8")).length,
    ).toBeGreaterThan(0);
  });

  it.each(ficheros)('%s: cada uno, «- "127.0.0.1:…:…"»', (f) => {
    for (const p of puertos(readFileSync(new URL(f, dir), "utf8"))) {
      expect(p, f).toMatch(/^- "127\.0\.0\.1:.+:\d+"$/);
    }
  });
});

// Un compose que sustituye la lista de volúmenes («volumes: !override», como el de la siembra) tiene que
// seguir montando el certificado del escucha WebSocket: sin /tls, el demonio no arranca su escucha
// (2026-11-14: la prueba de la siembra fallaba con «reading /tls/ws.crt: No such file or directory»).
describe("el certificado del escucha WebSocket en los compose del entorno", () => {
  it.each(ficheros)("%s: si sustituye los volúmenes, monta /tls de solo lectura", (f) => {
    const texto = readFileSync(new URL(f, dir), "utf8");
    if (f !== "compose.yml" && !/volumes: !override/.test(texto)) return;
    expect(texto, f).toMatch(/^\s*- \.\.\/\.cache\/entorno\/tls-ws:\/tls:ro,z$/m);
  });
});
