// SPDX-License-Identifier: GPL-3.0-or-later
// Las cuentas de las invariantes de los flujos (pruebas/flujos/geometria.ts; ADR-0021): qué se pisa,
// qué se sale de lado, qué no se puede pulsar y qué no tiene nombre.
import { describe, expect, it } from "vitest";
import {
  problemasDe,
  sePisan,
  sinProblemas,
  type Caja,
  type Medido,
} from "./../flujos/geometria.ts";

const caja = (x: number, y: number, w: number, h: number): Caja => ({ x, y, d: x + w, b: y + h });
const control = (quien: string, c: Caja, extra: Partial<Medido> = {}): Medido => ({
  quien,
  caja: c,
  encima: false,
  control: true,
  pulsable: true,
  nombre: quien,
  ...extra,
});

describe("sePisan", () => {
  it("se pisan si se cruzan más de 1 px en los dos ejes; un borde compartido o un píxel, no", () => {
    expect(sePisan(caja(0, 0, 10, 10), caja(5, 5, 10, 10))).toBe(true);
    expect(sePisan(caja(0, 0, 10, 10), caja(10, 0, 10, 10))).toBe(false);
    expect(sePisan(caja(0, 0, 10, 10), caja(9, 0, 10, 10))).toBe(false);
    expect(sePisan(caja(0, 0, 10, 10), caja(0, 20, 10, 10))).toBe(false);
  });
});

describe("problemasDe", () => {
  const base = { anchoVentana: 1000, anchoDocumento: 1000, h1: 1, foco: null };
  it("sin nada mal, sin problemas", () => {
    const p = problemasDe({
      ...base,
      elementos: [control("a", caja(0, 0, 50, 20)), control("b", caja(60, 0, 50, 20))],
    });
    expect(sinProblemas(p)).toBe(true);
  });
  it("lo que se pisa, por pares (la pestaña encima de la sesión, el 27/11)", () => {
    const p = problemasDe({
      ...base,
      elementos: [
        control("button.pestana-panel", caja(900, 10, 40, 40)),
        control("#sesion-estado", caja(880, 20, 100, 20)),
      ],
    });
    expect(p.pisan).toEqual(["button.pestana-panel / #sesion-estado"]);
    expect(sinProblemas(p)).toBe(false);
  });
  it("lo que está encima a propósito (un desplegable abierto) no pisa lo de abajo; entre sí, sí", () => {
    const p = problemasDe({
      ...base,
      elementos: [
        control("#menu a", caja(0, 0, 100, 20), { encima: true }),
        control("#menu b", caja(0, 10, 100, 20), { encima: true }),
        control("debajo", caja(0, 0, 100, 40)),
      ],
    });
    expect(p.pisan).toEqual(["#menu a / #menu b"]);
  });
  it("el desborde de lado, en píxeles, y qué se sale (solo si hay desborde)", () => {
    const p = problemasDe({ ...base, anchoDocumento: 1040, elementos: [], fuera: ["header «x»"] });
    expect(p.desborde).toBe(40);
    expect(p.desbordan).toEqual(["header «x»"]);
    expect(problemasDe({ ...base, elementos: [], fuera: ["header «x»"] }).desbordan).toEqual([]);
  });
  it("un control tapado (el botón de la clave, el 27/11) y uno sin nombre", () => {
    const p = problemasDe({
      ...base,
      elementos: [
        control("#clave-abrir", caja(0, 0, 50, 20), { pulsable: false }),
        control("button.icono", caja(100, 0, 20, 20), { nombre: " " }),
        { ...control("#estado", caja(200, 0, 50, 20)), control: false, pulsable: null, nombre: "" },
      ],
    });
    expect(p.noPulsables).toEqual(["#clave-abrir"]);
    expect(p.sinNombre).toEqual(["button.icono"]);
  });
  it("ninguno o dos h1, problema", () => {
    expect(sinProblemas(problemasDe({ ...base, h1: 0, elementos: [] }))).toBe(false);
    expect(sinProblemas(problemasDe({ ...base, h1: 2, elementos: [] }))).toBe(false);
  });
  it("lo que se sale de la ventana por un lado (el desplegable de la clave a 390 px, el 28/11)", () => {
    const p = problemasDe({
      ...base,
      elementos: [
        control("#clave-enviar", caja(-120, 300, 80, 30), { encima: true }),
        control("#salir", caja(940, 10, 50, 20)),
        control("dentro", caja(10, 10, 50, 20)),
      ],
    });
    expect(p.cortados).toEqual(["#clave-enviar"]);
    // Lo que recorta una barra que se desplaza de lado no cuenta.
    const barra = problemasDe({
      ...base,
      elementos: [control("#orden-enlace", caja(980, 60, 40, 30), { recortado: true })],
    });
    expect(barra.cortados).toEqual([]);
    expect(sinProblemas(p)).toBe(false);
  });
  it("el foco fuera de la vista o tapado, problema; a la vista o en nada, no", () => {
    const oculto = problemasDe({
      ...base,
      elementos: [],
      foco: { quien: "#clave-abrir", aLaVista: false },
    });
    expect(oculto.focoOculto).toBe("#clave-abrir");
    expect(sinProblemas(oculto)).toBe(false);
    const visto = problemasDe({
      ...base,
      elementos: [],
      foco: { quien: "#filtro", aLaVista: true },
    });
    expect(visto.focoOculto).toBeNull();
    expect(sinProblemas(visto)).toBe(true);
    expect(sinProblemas(problemasDe({ ...base, elementos: [] }))).toBe(true);
  });
});
