// SPDX-License-Identifier: GPL-3.0-or-later
// Cuándo manda el código TOTP la ayuda de entrada y cómo lee la respuesta de authentik (incidencia #18), sobre
// las secuencias de los dos fallos trazados el 29/12. Sin reloj: cada paso es un evento que se pasa a mano.
import { describe, expect, it } from "vitest";
import { CODE_STAGE, CodeWait } from "../navegador/entorno/espera-codigo.ts";

const CHALLENGE = ["component", "selected_challenge"];
const CODE = ["component", "code"];

/** Si una promesa ya se resolvió, sin esperar a ningún temporizador. */
async function settled(p: Promise<unknown>): Promise<boolean> {
  let done = false;
  void p.then(() => (done = true));
  await Promise.resolve();
  await Promise.resolve();
  return done;
}

describe("CodeWait: cuándo puede salir el código", () => {
  it("no antes de que la etapa pida su reto", async () => {
    const w = new CodeWait();
    expect(w.ready).toBe(false);
    expect(await settled(w.readyForCode())).toBe(false);
  });

  it("no mientras la petición selected_challenge de la propia página sigue en curso (la carrera del 29/12)", async () => {
    const w = new CodeWait();
    const ready = w.readyForCode();
    w.postStarted(CHALLENGE);
    expect(w.ready).toBe(false);
    expect(await settled(ready)).toBe(false);
    w.postFinished(CHALLENGE);
    expect(w.ready).toBe(true);
    expect(await settled(ready)).toBe(true);
  });

  it("los otros POST (usuario, contraseña) ni abren ni cierran la espera", () => {
    const w = new CodeWait();
    w.postStarted(["component", "uid_field"]);
    w.postFinished(["component", "uid_field"]);
    w.postStarted(["component", "password"]);
    w.postFinished(["component", "password"]);
    expect(w.ready).toBe(false);
  });
});

describe("CodeWait: qué contestó authentik", () => {
  it("otra etapa tras el código: entró, tarde lo que tarde el servidor (el servidor lento del 29/12)", async () => {
    const w = new CodeWait();
    w.postStarted(CHALLENGE);
    w.postFinished(CHALLENGE);
    const v = w.verdict();
    w.postStarted(CODE);
    expect(await settled(v)).toBe(false);
    w.postFinished(CODE);
    w.stageServed("xak-flow-redirect");
    expect(await v).toBe("accepted");
  });

  it("la etapa del código otra vez tras el código: no entró, y se dice en seguida", async () => {
    const w = new CodeWait();
    w.postStarted(CHALLENGE);
    w.postFinished(CHALLENGE);
    w.postStarted(CODE);
    w.stageServed(CODE_STAGE);
    expect(await w.verdict()).toBe("repeated");
  });

  it("la página fuera del flujo tras el código: entró, aunque el cuerpo de la etapa siguiente no se leyera (Chromium, 29/12)", async () => {
    const w = new CodeWait();
    w.postStarted(CHALLENGE);
    w.postFinished(CHALLENGE);
    const v = w.verdict();
    w.postStarted(CODE);
    expect(await settled(v)).toBe(false);
    w.pageLeftFlow();
    expect(await v).toBe("accepted");
  });

  it("dejar la página antes de mandar el código no decide nada", async () => {
    const w = new CodeWait();
    w.pageLeftFlow();
    expect(await settled(w.verdict())).toBe(false);
  });

  it("la etapa del código otra vez gana a una navegación posterior", async () => {
    const w = new CodeWait();
    w.postStarted(CODE);
    w.stageServed(CODE_STAGE);
    w.pageLeftFlow();
    expect(await w.verdict()).toBe("repeated");
  });

  it("una etapa servida antes de mandar el código no decide nada", async () => {
    const w = new CodeWait();
    w.stageServed(CODE_STAGE);
    expect(await settled(w.verdict())).toBe(false);
  });

  it("solo cuenta la primera etapa tras el código", async () => {
    const w = new CodeWait();
    w.postStarted(CODE);
    w.stageServed("xak-flow-redirect");
    w.stageServed(CODE_STAGE);
    expect(await w.verdict()).toBe("accepted");
  });
});
