// SPDX-License-Identifier: GPL-3.0-or-later
// La auditoría de las dependencias (desarrollo/auditar-dependencias.ts): sobre un
// informe de npm de verdad (pruebas/datos/auditoria/npm-audit.json, con su huella) y sobre informes
// hechos a mano para cada caso. El guion, también como proceso: con qué código sale.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  aceptaciones,
  decidir,
  hallazgos,
  informe,
  NoSePuedeDecidir,
  type Aceptacion,
} from "../../desarrollo/auditar-dependencias.ts";

const DATOS = join(import.meta.dirname, "..", "datos", "auditoria");
const GUION = join(import.meta.dirname, "..", "..", "desarrollo", "auditar-dependencias.ts");
const REAL = readFileSync(join(DATOS, "npm-audit.json"));

it("el informe de npm es el de PROCEDENCIA", () => {
  const huella = createHash("sha256").update(REAL).digest("hex");
  expect(readFileSync(join(DATOS, "PROCEDENCIA"), "utf8")).toContain(`sha256 ${huella}`);
});

/** Un informe de npm (auditReportVersion 2) con estos avisos, cada uno en su paquete. */
function informeCon(
  avisos: { ghsa: string; paquete: string; severidad: string; titulo?: string }[],
): unknown {
  const vulnerabilities: Record<string, unknown> = {};
  for (const a of avisos)
    vulnerabilities[a.paquete] = {
      name: a.paquete,
      severity: a.severidad,
      isDirect: false,
      via: [
        {
          source: 1,
          name: a.paquete,
          dependency: a.paquete,
          title: a.titulo ?? "un fallo",
          url: `https://github.com/advisories/${a.ghsa}`,
          severity: a.severidad,
          range: "<1.0.0",
        },
      ],
      nodes: [`node_modules/${a.paquete}`],
      fixAvailable: true,
    };
  // Un paquete afectado solo por depender de otro: su «via» es texto, y no es un aviso.
  vulnerabilities["envoltorio"] = {
    name: "envoltorio",
    severity: "critical",
    via: avisos.map((a) => a.paquete),
    nodes: [],
  };
  return { auditReportVersion: 2, vulnerabilities, metadata: {} };
}

const CRITICO = { ghsa: "GHSA-2222-3333-4444", paquete: "malo", severidad: "critical" };
const ALTO = { ghsa: "GHSA-cccc-ffff-gggg", paquete: "regular", severidad: "high" };
const MODERADO = { ghsa: "GHSA-hhhh-jjjj-mmmm", paquete: "leve", severidad: "moderate" };
const aceptar = (o: Partial<Aceptacion> = {}): Aceptacion => ({
  ghsa: CRITICO.ghsa,
  paquete: CRITICO.paquete,
  motivo: "solo en Windows; no corre en ninguno",
  quien: "alice",
  hasta: "2027-01-31",
  ...o,
});

describe("los avisos de un informe", () => {
  it("el de npm de verdad: cross-spawn (crítico y alto) y ws (alto), uno por aviso y paquete", () => {
    const hs = hallazgos(JSON.parse(REAL.toString("utf8")));
    const criticos = hs.filter((h) => h.severidad === "critical");
    expect(criticos.length).toBeGreaterThan(0);
    expect(new Set(criticos.map((h) => h.paquete))).toEqual(new Set(["cross-spawn"]));
    // Los altos: dos de cross-spawn y el de ws (GHSA-37g9-w4hg-h9qr).
    expect(new Set(hs.filter((h) => h.severidad === "high").map((h) => h.paquete))).toEqual(
      new Set(["cross-spawn", "ws"]),
    );
    expect(hs.find((h) => h.paquete === "ws")?.ghsa).toBe("GHSA-37g9-w4hg-h9qr");
    for (const h of hs) expect(h.ghsa).toMatch(/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/);
    expect(new Set(hs.map((h) => `${h.ghsa} ${h.paquete}`)).size).toBe(hs.length);
  });

  it("las entradas de texto de «via» no son avisos", () => {
    const hs = hallazgos(informeCon([MODERADO]));
    expect(hs).toEqual([{ ...MODERADO, severidad: "moderate", titulo: "un fallo" }]);
  });

  it("lo que no se sabe leer no se da por bueno: no se puede decidir", () => {
    const malos: unknown[] = [
      null,
      [],
      { error: { summary: "" }, message: "request failed" },
      { auditReportVersion: 1, vulnerabilities: {} },
      { auditReportVersion: 2 },
      { auditReportVersion: 2, vulnerabilities: { x: { severity: "critical" } } },
      {
        auditReportVersion: 2,
        vulnerabilities: { x: { via: [{ name: "x", severity: "critical" }] } },
      },
      {
        auditReportVersion: 2,
        vulnerabilities: {
          x: {
            via: [
              {
                name: "x",
                severity: "grave",
                url: "https://github.com/advisories/GHSA-2222-3333-4444",
              },
            ],
          },
        },
      },
    ];
    for (const m of malos) expect(() => hallazgos(m), JSON.stringify(m)).toThrow(NoSePuedeDecidir);
  });
});

describe("decidir", () => {
  const hs = hallazgos(informeCon([CRITICO, ALTO, MODERADO]));

  it("un crítico sin aceptar para; un alto se dice; un moderado solo se cuenta", () => {
    const d = decidir(hs, [], "2026-12-13");
    expect(d.fallos.map((h) => h.paquete)).toEqual(["malo"]);
    expect(d.avisos.map((h) => h.paquete)).toEqual(["regular"]);
    expect(d.cuentas).toEqual({ info: 0, low: 0, moderate: 1, high: 1, critical: 1 });
  });

  it("aceptado hasta su fecha, incluida; el día después vuelve a parar, y se dice", () => {
    const a = aceptar({ hasta: "2026-12-31" });
    expect(decidir(hs, [a], "2026-12-31").fallos).toEqual([]);
    expect(decidir(hs, [a], "2026-12-31").aceptados.map((h) => h.paquete)).toEqual(["malo"]);
    const despues = decidir(hs, [a], "2027-01-01");
    expect(despues.fallos.map((h) => h.paquete)).toEqual(["malo"]);
    expect(despues.caducadas).toEqual([a]);
  });

  it("la aceptación es de ese aviso en ese paquete: otro paquete u otro aviso siguen parando", () => {
    expect(decidir(hs, [aceptar({ paquete: "otro" })], "2026-12-13").fallos).toHaveLength(1);
    expect(
      decidir(hs, [aceptar({ ghsa: "GHSA-2222-3333-4445" })], "2026-12-13").fallos,
    ).toHaveLength(1);
  });

  it("una aceptación que no casa con ningún aviso sobra, y se dice", () => {
    const sobra = aceptar({ ghsa: "GHSA-vvvv-wwww-xxxx", paquete: "ya-no" });
    const d = decidir(hs, [aceptar(), sobra], "2026-12-13");
    expect(d.sobrantes).toEqual([sobra]);
    expect(informe(d).join("\n")).toContain("GHSA-vvvv-wwww-xxxx ya-no");
  });

  it("el informe dice cada crítico, cada alto y las cuentas", () => {
    const l = informe(decidir(hs, [], "2026-12-13"));
    expect(l[0]).toBe("dependencias: info 0, low 0, moderate 1, high 1, critical 1");
    expect(l).toContain(`CRÍTICO sin aceptar: ${CRITICO.ghsa} malo: un fallo`);
    expect(l).toContain(`alto (se dice, no para): ${ALTO.ghsa} regular: un fallo`);
  });
});

describe("la lista de aceptados", () => {
  it("una buena pasa entera", () => {
    expect(aceptaciones([aceptar()])).toEqual([aceptar()]);
    expect(aceptaciones([])).toEqual([]);
  });

  it("cualquier entrada que no vale, y no se decide", () => {
    const malas: unknown[] = [
      {},
      [{ ...aceptar(), extra: 1 }],
      [{ ...aceptar(), ghsa: "CVE-2026-0001" }],
      [{ ...aceptar(), motivo: "  " }],
      [{ ...aceptar(), quien: "" }],
      [{ ...aceptar(), hasta: "31/12/2026" }],
      [{ ...aceptar(), hasta: "2026-13-45" }],
      [aceptar(), aceptar()],
    ];
    for (const m of malas)
      expect(() => aceptaciones(m), JSON.stringify(m)).toThrow(NoSePuedeDecidir);
  });

  it("la del repositorio vale", () => {
    const repo: unknown = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "..", "dependencias-aceptadas.json"), "utf8"),
    );
    expect(() => aceptaciones(repo)).not.toThrow();
  });
});

describe("el guion, como proceso", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  const correr = (
    informeJson: unknown,
    aceptados: unknown,
  ): Promise<{ codigo: number; salida: string }> => {
    dir = mkdtempSync(join(tmpdir(), "mae-web-auditoria-"));
    const i = join(dir, "auditoria.json");
    const a = join(dir, "aceptados.json");
    writeFileSync(i, typeof informeJson === "string" ? informeJson : JSON.stringify(informeJson));
    writeFileSync(a, JSON.stringify(aceptados));
    return new Promise((ok) => {
      execFile(process.execPath, [GUION, i, a], { timeout: 30_000 }, (e, so, se) => {
        ok({ codigo: e === null ? 0 : typeof e.code === "number" ? e.code : -1, salida: so + se });
      });
    });
  };

  it("el informe de verdad, sin aceptar nada: 1, y nombra cross-spawn", async () => {
    const r = await correr(REAL.toString("utf8"), []);
    expect(r.codigo).toBe(1);
    expect(r.salida).toContain("CRÍTICO sin aceptar: GHSA-");
    expect(r.salida).toMatch(/CRÍTICO sin aceptar: GHSA-\S+ cross-spawn/);
  });

  it("con los críticos aceptados: 0", async () => {
    const criticos = hallazgos(JSON.parse(REAL.toString("utf8"))).filter(
      (h) => h.severidad === "critical",
    );
    const r = await correr(
      REAL.toString("utf8"),
      criticos.map((h) => aceptar({ ghsa: h.ghsa, paquete: h.paquete, hasta: "2999-12-31" })),
    );
    expect(r.salida).toContain("aceptado: GHSA-");
    expect(r.codigo).toBe(0);
  });

  it("npm sin registro, o un informe que no es JSON: 2, y lo dice", async () => {
    const sinRed = await correr(
      { message: "request failed", error: { summary: "", detail: "" } },
      [],
    );
    expect(sinRed.codigo).toBe(2);
    expect(sinRed.salida).toContain("dependencias: no se puede decidir: npm no pudo auditar");
    expect((await correr("no es json", [])).codigo).toBe(2);
  });
});
