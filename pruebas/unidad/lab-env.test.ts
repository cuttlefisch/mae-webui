// SPDX-License-Identifier: GPL-3.0-or-later
// La semilla TOTP de la cuenta de prueba del laboratorio (pruebas/lab/lab-env.ts): base32 (RFC 4648) a
// hex, con sus vectores de prueba; y el código, con el de la RFC 6238 (SHA-1, el paso 1).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codigoTotp } from "../../desarrollo/authentik.ts";
import { base32ToHex, esperaTotp, totpFresh, type LabConfig } from "../lab/lab-env.ts";

const hex = (s: string) => Buffer.from(s, "latin1").toString("hex");

describe("base32ToHex", () => {
  it("los vectores de la RFC 4648, con y sin relleno, en mayúsculas o minúsculas", () => {
    expect(base32ToHex("MY======")).toBe(hex("f"));
    expect(base32ToHex("MZXQ====")).toBe(hex("fo"));
    expect(base32ToHex("MZXW6===")).toBe(hex("foo"));
    expect(base32ToHex("MZXW6YQ=")).toBe(hex("foob"));
    expect(base32ToHex("MZXW6YTB")).toBe(hex("fooba"));
    expect(base32ToHex("mzxw6ytboi")).toBe(hex("foobar"));
  });
  it("lo que no es base32, error (sin decir qué traía)", () => {
    expect(() => base32ToHex("MZXW6YT1")).toThrow("no es base32");
  });
  it("con codigoTotp, el código de la RFC 6238 (la semilla de 20 bytes, en base32)", () => {
    // "12345678901234567890" en base32; en el paso 1 (T = 59 s) da 94287082 (8 cifras): 287082.
    expect(codigoTotp(base32ToHex("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"), 1)).toBe("287082");
  });
});

describe("esperaTotp: nunca un paso ya usado (authentik lo cuenta como intento fallido)", () => {
  const paso = 59_000_000;
  const t = paso * 30_000;
  it("libre: el paso de ahora es posterior al último usado", () => {
    expect(esperaTotp(t + 10_000, paso - 1)).toBe(0);
  });
  it("el de ahora ya se usó: hasta el principio del siguiente", () => {
    expect(esperaTotp(t + 10_000, paso)).toBe(20_000);
    expect(esperaTotp(t, paso)).toBe(30_000);
  });
  it("un último usado por delante del reloj (otro reloj): hasta después de ese", () => {
    expect(esperaTotp(t + 10_000, paso + 1)).toBe(50_000);
  });
});

describe("totpFresh: entre dos entradas seguidas, otro paso (también entre fases: en LAB_STATE_DIR)", () => {
  let dir: string | undefined;
  afterEach(() => {
    vi.useRealTimers();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });
  it("la segunda, en el mismo medio minuto, espera al paso siguiente y da otro código", async () => {
    dir = mkdtempSync(join(tmpdir(), "lab-env-"));
    const cfg = {
      stateDir: dir,
      totpSecretHex: "3132333435363738393031323334353637383930",
    } as LabConfig;
    vi.useFakeTimers({ now: 59_000_000 * 30_000 + 5_000 });
    const primero = await totpFresh(cfg);
    expect(readFileSync(join(dir, "ultimo-paso-totp"), "utf8")).toBe("59000000");
    let segundo: string | undefined;
    const p = totpFresh(cfg).then((c) => (segundo = c));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(segundo).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    await p;
    expect(readFileSync(join(dir, "ultimo-paso-totp"), "utf8")).toBe("59000001");
    expect(segundo).toBe(codigoTotp(cfg.totpSecretHex, 59_000_001));
    expect(segundo).not.toBe(primero);
  });
});
