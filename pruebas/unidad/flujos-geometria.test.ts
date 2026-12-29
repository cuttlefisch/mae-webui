// SPDX-License-Identifier: GPL-3.0-or-later
// Las cuentas de las invariantes de los flujos (pruebas/flujos/geometria.ts; ADR-0021): qué se pisa,
// qué se sale de lado, qué no se puede pulsar y qué no tiene nombre.
import { describe, expect, it } from "vitest";
import {
  esquinasSePisan,
  penetracion,
  problemasDe,
  sePisan,
  sinProblemas,
  type Caja,
  type Medido,
  type Punto,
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

/** Las esquinas de una caja de w × h con su esquina de arriba a la izquierda en (x, y), girada `grados` sobre ella. */
const girada = (x: number, y: number, w: number, h: number, grados = 0): Punto[] => {
  const [c, s] = [Math.cos((grados * Math.PI) / 180), Math.sin((grados * Math.PI) / 180)];
  return [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ].map(([u = 0, v = 0]) => ({ x: x + u * c - v * s, y: y + u * s + v * c }));
};
const enCaja = (e: Punto[]): Caja => ({
  x: Math.min(...e.map((p) => p.x)),
  y: Math.min(...e.map((p) => p.y)),
  d: Math.max(...e.map((p) => p.x)),
  b: Math.max(...e.map((p) => p.y)),
});

describe("esquinasSePisan: cajas giradas (los nombres de la vista en 3D)", () => {
  it("sin girar, lo mismo que sePisan (un borde compartido, o 1 px, no cuenta)", () => {
    const casos: [Punto[], Punto[]][] = [
      [girada(0, 0, 10, 10), girada(5, 5, 10, 10)],
      [girada(0, 0, 10, 10), girada(10, 0, 10, 10)],
      [girada(0, 0, 10, 10), girada(9, 0, 10, 10)],
      [girada(0, 0, 10, 10), girada(0, 20, 10, 10)],
      [girada(0, 0, 100, 16), girada(98, 14, 50, 16)],
      [girada(0, 0, 100, 16), girada(97, 13, 50, 16)],
    ];
    for (const [a, b] of casos) expect(esquinasSePisan(a, b)).toBe(sePisan(enCaja(a), enCaja(b)));
    expect(penetracion(girada(0, 0, 10, 10), girada(5, 3, 10, 10))).toBeCloseTo(5);
  });
  it("dos nombres paralelos a lo largo de una diagonal: sus cajas alineadas se pisan, ellos no", () => {
    const a = girada(0, 0, 200, 16, 30);
    const b = girada(0, 30, 200, 16, 30);
    expect(sePisan(enCaja(a), enCaja(b))).toBe(true);
    expect(esquinasSePisan(a, b)).toBe(false);
  });
  it("dos que se cruzan, o uno girado encima de otro, sí", () => {
    expect(esquinasSePisan(girada(0, 50, 200, 16, -30), girada(0, 0, 200, 16, 30))).toBe(true);
    expect(esquinasSePisan(girada(10, 10, 120, 16, 20), girada(20, 15, 60, 16))).toBe(true);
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
  it("con capas (las plantas en 3D): lo de plantas distintas no se pisa; en la misma planta y con lo de fuera, sí", () => {
    const p = problemasDe({
      ...base,
      elementos: [
        control("nodo A (planta 0)", caja(100, 100, 30, 30), { capa: 0 }),
        control("nodo B (planta 1)", caja(110, 110, 30, 30), { capa: 1 }),
        control("nodo C (planta 0)", caja(115, 115, 30, 30), { capa: 0 }),
        control("botón de fuera", caja(400, 100, 30, 30)),
        control("otro de fuera", caja(410, 110, 30, 30)),
      ],
    });
    // Lo de la escena entera apiñado (el 29/11, la escena de 60 px): los de una misma planta, sí.
    expect(p.pisan).toEqual([
      "nodo A (planta 0) / nodo C (planta 0)",
      "botón de fuera / otro de fuera",
    ]);
  });
  it("lo recortado por un contenedor con desplazamiento no pisa: se compara lo que se ve", () => {
    // El panel de las plantas, desplazado bajo la cabecera: su caja entera llega a ella; lo que se ve,
    // no (su contenedor lo recorta en y=60).
    const panel = control("aside#plantas-rail", caja(900, 20, 280, 300), {
      cajaVisible: caja(900, 60, 280, 260),
    });
    const salir = control("button#salir", caja(1100, 20, 50, 30));
    expect(problemasDe({ ...base, elementos: [panel, salir] }).pisan).toEqual([]);
    // Sin recorte (o si lo que se ve llega), sí.
    const sinRecorte = control("aside#plantas-rail", caja(900, 20, 280, 300));
    expect(problemasDe({ ...base, elementos: [sinRecorte, salir] }).pisan).toEqual([
      "aside#plantas-rail / button#salir",
    ]);
  });
  it("una capa con lo de fuera, sí se pisa", () => {
    const p = problemasDe({
      ...base,
      elementos: [
        control("nodo A (planta 0)", caja(100, 100, 30, 30), { capa: 0 }),
        control("botón de fuera", caja(110, 110, 30, 30)),
      ],
    });
    expect(p.pisan).toEqual(["nodo A (planta 0) / botón de fuera"]);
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
  it("lo de dos cosas encima distintas no se pisa entre sí; lo de una misma, sí", () => {
    // El panel del buscador (raíz 1) sobre la lista abierta del explorador (raíz 0), a 390 px.
    const p = problemasDe({
      ...base,
      elementos: [
        control("explorador a", caja(0, 0, 100, 20), { encima: true, raizEncima: 0 }),
        control("explorador b", caja(0, 10, 100, 20), { encima: true, raizEncima: 0 }),
        control("panel a", caja(0, 0, 100, 20), { encima: true, raizEncima: 1 }),
      ],
    });
    expect(p.pisan).toEqual(["explorador a / explorador b"]);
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
