// SPDX-License-Identifier: GPL-3.0-or-later
import { createPublicKey, X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  clavePublicaCruda,
  crearIdentidad,
  huella,
  lineaAutorizada,
  numeroDeSerie,
} from "../../src/demonio/identidad.ts";

describe("identidades Ed25519 para mae-daemon", () => {
  it("la huella es la de MAE (vector tomado de `mae-daemon authorize` en 12de4942)", () => {
    const crudos = Buffer.from("yks82MBD/oFxhVr0F1Tfr96BbjafjoFmzsxfC+6dvWQ=", "base64");
    expect(huella(crudos)).toBe("SHA256:" + "HR7WM6PnUs4iyan+vhNS7DrFjgu1dqPxdh859j3JcxI");
    expect(() => huella(crudos.subarray(1))).toThrow(/32 bytes/);
  });

  it("la línea de authorized_keys y sus etiquetas", () => {
    const crudos = Buffer.alloc(32, 7);
    expect(lineaAutorizada(crudos, "editor-a")).toBe(
      `mae-ed25519 ${crudos.toString("base64")} editor-a`,
    );
    expect(() => lineaAutorizada(crudos, "dos palabras")).toThrow(/etiqueta/);
    expect(() => lineaAutorizada(crudos, "")).toThrow(/etiqueta/);
  });

  it("el certificado es X.509 v3 autofirmado con la clave de la identidad", () => {
    const ahora = new Date("2026-11-07T12:00:00Z");
    const i = crearIdentidad("editor-x", ahora);
    const cert = new X509Certificate(i.certificado);
    expect(cert.subject).toBe("CN=editor-x");
    expect(cert.issuer).toBe("CN=editor-x");
    expect(cert.publicKey.asymmetricKeyType).toBe("ed25519");
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(new Date(cert.validFrom).getTime()).toBeLessThan(ahora.getTime());
    expect(new Date(cert.validTo).getTime()).toBeGreaterThan(ahora.getTime() + 365 * 24 * 3600e3);
    const publica = createPublicKey(i.clave);
    expect(clavePublicaCruda(publica).equals(clavePublicaCruda(cert.publicKey))).toBe(true);
    expect(i.huella).toBe(huella(clavePublicaCruda(publica)));
    expect(i.linea).toBe(lineaAutorizada(clavePublicaCruda(publica), "editor-x"));
  });

  it("el número de serie nunca lleva ceros de relleno, que DER prohíbe (1 de cada 256 antes)", () => {
    for (const primero of [0x00, 0x3f, 0x80, 0xff]) {
      const aleatorio = Buffer.alloc(16, 0x11);
      aleatorio[0] = primero;
      aleatorio[1] = 0x05; // con 00 delante, esto sería relleno
      const serie = numeroDeSerie(aleatorio);
      expect(serie[0]).toBeGreaterThanOrEqual(0x40);
      expect(serie[0]).toBeLessThanOrEqual(0x7f);
      const i = crearIdentidad("editor-s", new Date("2026-11-07T00:00:00Z"), aleatorio);
      expect(new X509Certificate(i.certificado).serialNumber.toLowerCase()).toBe(
        serie.toString("hex"),
      );
    }
    expect(() => numeroDeSerie(Buffer.alloc(15))).toThrow(/16 bytes/);
  });

  it("fechas desde 2050 en GeneralizedTime y nombres largos (longitudes DER de dos bytes)", () => {
    const i = crearIdentidad("e".repeat(300), new Date("2045-06-01T00:00:00Z"));
    const cert = new X509Certificate(i.certificado);
    expect(cert.subject).toBe(`CN=${"e".repeat(300)}`);
    expect(new Date(cert.validTo).getUTCFullYear()).toBe(2055);
    expect(new Date(cert.validFrom).getUTCFullYear()).toBe(2045);
    expect(cert.verify(cert.publicKey)).toBe(true);
  });

  it("dos identidades no comparten clave", () => {
    expect(crearIdentidad("a").huella).not.toBe(crearIdentidad("a").huella);
  });

  it("una clave que no es Ed25519 no se acepta", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    expect(() => clavePublicaCruda(publicKey)).toThrow(/Ed25519/);
  });
});
