// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cargarMaeOrg, HuellaIncorrecta } from "../../src/mae-org/cargar";
import { WASM_SHA256 } from "../../src/mae-org/huella";
import { MaeOrg } from "mae-org";
import { bytesWasm } from "./bytes";

// La versión de la API de la etiqueta fijada (mae-org-vX.Y.Z en fijado.env).
const API = (/^ETIQUETA=mae-org-v([0-9.]+)$/m.exec(
  readFileSync(new URL("../../vendor/mae-org/fijado.env", import.meta.url), "utf8"),
) ?? [])[1];

describe("huella de mae-org", () => {
  it("la constante del editor es la de vendor/mae-org/fijado.env", () => {
    const fijado = readFileSync(
      new URL("../../vendor/mae-org/fijado.env", import.meta.url),
      "utf8",
    );
    const linea = /^WASM_SHA256=([0-9a-f]{64})$/m.exec(fijado);
    expect(linea?.[1]).toBe(WASM_SHA256);
  });

  it("carga el WASM fijado", async () => {
    const m = await cargarMaeOrg(bytesWasm());
    expect(m.version().api).toBe(API);
  });

  it("rechaza un WASM con un byte cambiado", async () => {
    const bytes = new Uint8Array(bytesWasm());
    bytes[1000] = (bytes[1000] ?? 0) ^ 0xff;
    await expect(cargarMaeOrg(bytes.buffer)).rejects.toBeInstanceOf(HuellaIncorrecta);
  });

  it("comprueba e instancia la misma copia: cambiar los bytes después de llamar no cuela", async () => {
    const bytes = new Uint8Array(bytesWasm());
    const carga = cargarMaeOrg(bytes.buffer);
    // Mientras se calcula la huella (asíncrono), quien llamó cambia su búfer.
    bytes.fill(0, 0, 64);
    const m = await carga;
    expect(m.version().api).toBe(API);
  });

  it("desde v0.3.0 el módulo no responde sin semilla: por eso solo se instancia con el cargador", async () => {
    // El cargador (vendor/mae-org/mae-org.mjs) llama a mae_org_seed con 128 bits de
    // crypto.getRandomValues en cada instancia; uno hecho a mano, sin semilla, no sirve.
    const modulo = new WebAssembly.Module(bytesWasm());
    const sinSemilla = new MaeOrg(new WebAssembly.Instance(modulo, {}), modulo);
    expect(() => sinSemilla.syntax({ text: "* Hola\n" })).toThrow(/not seeded/);
    const m = await cargarMaeOrg(bytesWasm());
    expect(m.syntax({ text: "* Hola\n" }).kinds).toContain("HEADLINE");
  });
});
