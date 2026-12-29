// SPDX-License-Identifier: GPL-3.0-or-later
// El binario del demonio de las pruebas (desarrollo/demonio-lector.ts, binarioDelDemonio): se saca de la
// imagen una vez por imagen y después solo se copia. Con un docker de mentira que apunta lo que se le pide.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { binarioDelDemonio, commitFijado, type Docker } from "../../desarrollo/demonio-lector.ts";

const IMAGEN = `mae-web-demonio:${commitFijado().slice(0, 12)}-0a1b2c3d`;

let dir: string;
let pedidos: string[][];
/** Un docker de mentira: la imagen `IMAGEN` con id `id`; cp escribe `contenido`, o falla. */
const docker =
  (id: string, contenido: string, cpFalla = false): Docker =>
  (args) => {
    pedidos.push(args);
    if (args[0] === "images") return Promise.resolve(`otra:1 ffffffffffff\n${IMAGEN} ${id}\n`);
    if (args[0] === "create") return Promise.resolve("contenedor-1\n");
    if (args[0] === "cp") {
      if (cpFalla) return Promise.reject(new Error("docker cp: código 1"));
      writeFileSync(args[3] ?? "", contenido);
      return Promise.resolve("");
    }
    return Promise.resolve("");
  };
const ordenes = () => pedidos.map((a) => a[0]);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "demonio-binario-"));
  pedidos = [];
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("binarioDelDemonio", () => {
  it("la primera vez lo saca de la imagen (create, cp, rm); después, con la misma imagen, solo lo copia", async () => {
    const cache = join(dir, "cache");
    await binarioDelDemonio(join(dir, "a"), docker("0123456789ab", "binario-1"), cache, null);
    expect(ordenes()).toEqual(["images", "create", "cp", "rm"]);
    pedidos = [];
    await binarioDelDemonio(join(dir, "b"), docker("0123456789ab", "otro"), cache, null);
    expect(ordenes()).toEqual(["images"]);
    for (const f of ["a", "b"]) {
      expect(readFileSync(join(dir, f), "utf8")).toBe("binario-1");
      expect(statSync(join(dir, f)).mode & 0o777).toBe(0o755);
    }
  });

  it("otra imagen (otro id), otro binario: se saca otra vez", async () => {
    const cache = join(dir, "cache");
    await binarioDelDemonio(join(dir, "a"), docker("0123456789ab", "binario-1"), cache, null);
    pedidos = [];
    await binarioDelDemonio(
      join(dir, "b"),
      docker("sha256:" + "c".repeat(64), "binario-2"),
      cache,
      null,
    );
    expect(ordenes()).toEqual(["images", "create", "cp", "rm"]);
    expect(readFileSync(join(dir, "b"), "utf8")).toBe("binario-2");
    // Solo queda el de la imagen de ahora.
    expect(readdirSync(cache)).toEqual(["c".repeat(64)]);
  });

  it("si cp falla: el contenedor se borra igual, no se guarda nada, y la vez siguiente se saca otra vez", async () => {
    const cache = join(dir, "cache");
    await expect(
      binarioDelDemonio(join(dir, "a"), docker("0123456789ab", "x", true), cache, null),
    ).rejects.toThrow(/docker cp/);
    expect(ordenes()).toEqual(["images", "create", "cp", "rm"]);
    expect(readdirSync(join(cache, "0123456789ab"))).toEqual([]);
    pedidos = [];
    await binarioDelDemonio(join(dir, "a"), docker("0123456789ab", "binario-1"), cache, null);
    expect(ordenes()).toEqual(["images", "create", "cp", "rm"]);
  });

  it("sin la imagen del commit fijado, o sin un id que sea un id: un error, sin crear nada", async () => {
    const sin: Docker = (args) => {
      pedidos.push(args);
      return Promise.resolve("otra:1 ffffffffffff\n");
    };
    await expect(binarioDelDemonio(join(dir, "a"), sin, join(dir, "cache"), null)).rejects.toThrow(
      /no hay imagen/,
    );
    for (const id of ["", "../../x", "ZZZZZZZZZZZZ"])
      await expect(
        binarioDelDemonio(join(dir, "a"), docker(id, "x"), join(dir, "cache"), null),
      ).rejects.toThrow(/id/);
    expect(ordenes().filter((o) => o === "create")).toEqual([]);
  });

  it("con dos imágenes del mismo commit, la de MAE_WEB_IMAGEN_DEMONIO (la que construyó el entorno); sin ella, dos son un error", async () => {
    const vieja = `mae-web-demonio:${commitFijado().slice(0, 12)}-11111111`;
    const dos: Docker = (args) => {
      pedidos.push(args);
      if (args[0] === "images")
        return Promise.resolve(`${vieja} aaaaaaaaaaaa\n${IMAGEN} bbbbbbbbbbbb\n`);
      if (args[0] === "create") return Promise.resolve("contenedor-1\n");
      if (args[0] === "cp") writeFileSync(args[3] ?? "", "binario");
      return Promise.resolve("");
    };
    await binarioDelDemonio(join(dir, "a"), dos, join(dir, "cache"), IMAGEN);
    // Sacado de la de la configuración de ahora, no de la primera de la lista.
    expect(pedidos.find((a) => a[0] === "create")).toContain(IMAGEN);
    expect(readdirSync(join(dir, "cache"))).toEqual(["bbbbbbbbbbbb"]);
    // La que se pide y no está: un error, sin crear nada.
    pedidos = [];
    await expect(
      binarioDelDemonio(join(dir, "b"), dos, join(dir, "cache"), `${IMAGEN}x`),
    ).rejects.toThrow(/no hay imagen/);
    // Sin decir cuál, dos del mismo commit no se eligen a ciegas.
    await expect(binarioDelDemonio(join(dir, "c"), dos, join(dir, "cache"), null)).rejects.toThrow(
      /dos imágenes|más de una/,
    );
    expect(ordenes().filter((o) => o === "create")).toEqual([]);
  });
});
