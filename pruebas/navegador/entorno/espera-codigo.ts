// SPDX-License-Identifier: GPL-3.0-or-later
// Cuándo se puede mandar el código TOTP a authentik, y qué contestó, decidido por las propias peticiones del
// flujo (incidencia #18). Pura: sin Playwright y sin reloj; la ayuda de las pruebas le pasa las peticiones y
// respuestas del ejecutor según ocurren.
//
// Por qué cada regla:
// - Cuando la etapa del código se pinta con un solo dispositivo, la página de authentik manda sola un POST con
//   `selected_challenge`. Si el código sale mientras esa petición sigue en curso, authentik acepta el código
//   (302), pero la otra acaba después y el flujo vuelve a la etapa del código, sin errores (traza del 29/12).
//   Así que el código espera a que esa petición haya ACABADO.
// - Si el código entró lo dice la etapa que authentik sirve después, no que un campo desaparezca en un plazo
//   fijo: otra etapa es que entró; la del código otra vez, que no, y se dice en seguida. Un servidor lento
//   (36 s del clic a la app, traza del 29/12) no es un fallo.
// - Que la página deje la del flujo de authentik tras el código también es que entró: en Chromium, la página se
//   va a la aplicación unos 300 ms después de recibir la etapa siguiente, y el cuerpo de esa respuesta ya no se
//   puede leer (29/12, c35b11a: diez entradas buenas esperaron hasta el tope de la prueba). La etapa del código
//   otra vez no se va de la página, así que esa sí se lee.

/** La etapa de authentik que pide el código TOTP. */
export const CODE_STAGE = "ak-stage-authenticator-validate";

export type Verdict = "accepted" | "repeated";

export class CodeWait {
  private challengeSeen = false;
  private challengesInFlight = 0;
  private codeSent = false;
  private verdictGiven: Verdict | undefined;
  private onReady: (() => void)[] = [];
  private onVerdict: ((v: Verdict) => void)[] = [];

  /** Empieza un POST al ejecutor del flujo; `fields`, las claves de su cuerpo JSON. */
  postStarted(fields: readonly string[]): void {
    if (fields.includes("selected_challenge")) {
      this.challengeSeen = true;
      this.challengesInFlight++;
    }
    if (fields.includes("code")) this.codeSent = true;
  }

  /** Ese POST acabó (su respuesta llegó entera, o falló). */
  postFinished(fields: readonly string[]): void {
    if (fields.includes("selected_challenge") && this.challengesInFlight > 0)
      this.challengesInFlight--;
    if (this.ready) for (const f of this.onReady.splice(0)) f();
  }

  /** El ejecutor sirvió una etapa (el `component` de su JSON). Solo cuenta la que llega después del código. */
  stageServed(component: string): void {
    this.decide(component === CODE_STAGE ? "repeated" : "accepted");
  }

  /** La página dejó la del flujo de authentik (navegó fuera de él). Tras el código, es que entró. */
  pageLeftFlow(): void {
    this.decide("accepted");
  }

  private decide(v: Verdict): void {
    if (!this.codeSent || this.verdictGiven !== undefined) return;
    this.verdictGiven = v;
    for (const f of this.onVerdict.splice(0)) f(v);
  }

  /** Verdadero cuando el código puede salir: la página pidió su reto y esa petición acabó. */
  get ready(): boolean {
    return this.challengeSeen && this.challengesInFlight === 0;
  }

  /** Se resuelve cuando `ready` es verdadero. */
  readyForCode(): Promise<void> {
    if (this.ready) return Promise.resolve();
    return new Promise((r) => this.onReady.push(r));
  }

  /** Se resuelve con lo primero que pase tras el código: otra etapa o la página fuera del flujo, «accepted»
   * (entró); la etapa del código otra vez, «repeated» (no entró). */
  verdict(): Promise<Verdict> {
    if (this.verdictGiven !== undefined) return Promise.resolve(this.verdictGiven);
    return new Promise((r) => this.onVerdict.push(r));
  }
}
