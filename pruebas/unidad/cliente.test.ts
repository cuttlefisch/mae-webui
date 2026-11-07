// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { ClienteMaeOrg, type PuertoWorker } from "../../src/mae-org/cliente";
import type { Peticion, Respuesta } from "../../src/mae-org/protocolo";

/** Un Worker de mentira: guarda lo enviado y deja a la prueba responder cuando y como quiera. */
class WorkerFalso extends EventTarget implements PuertoWorker {
  enviados: Peticion[] = [];
  terminado = false;
  fallarAlEnviar = false;
  override addEventListener = super.addEventListener.bind(this) as PuertoWorker["addEventListener"];
  postMessage(m: unknown): void {
    if (this.fallarAlEnviar) throw new DOMException("no se puede clonar", "DataCloneError");
    this.enviados.push(m as Peticion);
  }
  terminate(): void {
    this.terminado = true;
  }
  responder(r: Respuesta): void {
    this.dispatchEvent(new MessageEvent("message", { data: r }));
  }
  fallar(mensaje: string): void {
    const e = new Event("error") as ErrorEvent;
    Object.defineProperty(e, "message", { value: mensaje });
    this.dispatchEvent(e);
  }
}

const html = (h: string) => ({ html: h, diagnosticos: [] });

describe("cliente del Worker de mae-org", () => {
  it("cada respuesta va a su petición aunque lleguen desordenadas", async () => {
    const w = new WorkerFalso();
    const c = new ClienteMaeOrg(w);
    const a = c.componer({ texto: "a", enlaces: {} });
    const b = c.componer({ texto: "b", enlaces: {} });
    const [pa, pb] = w.enviados;
    w.responder({ id: pb?.id ?? -1, ok: true, resultado: html("B") });
    w.responder({ id: pa?.id ?? -1, ok: true, resultado: html("A") });
    expect((await a).html).toBe("A");
    expect((await b).html).toBe("B");
    expect(c.enCurso).toBe(0);
  });

  it("una respuesta de error rechaza solo su petición", async () => {
    const w = new WorkerFalso();
    const c = new ClienteMaeOrg(w);
    const a = c.resaltar("x");
    const b = c.resaltar("y");
    w.responder({ id: w.enviados[0]?.id ?? -1, ok: false, error: "mal" });
    w.responder({ id: w.enviados[1]?.id ?? -1, ok: true, resultado: [] });
    await expect(a).rejects.toThrow("mal");
    await expect(b).resolves.toEqual([]);
  });

  it("si el Worker falla, rechaza las pendientes y las nuevas en el acto", async () => {
    const w = new WorkerFalso();
    const c = new ClienteMaeOrg(w);
    const a = c.resaltar("x");
    w.fallar("se cayó");
    await expect(a).rejects.toThrow("se cayó");
    await expect(c.resaltar("y")).rejects.toThrow("se cayó");
    expect(w.enviados).toHaveLength(1);
    expect(c.enCurso).toBe(0);
  });

  it("terminar() termina el Worker y rechaza las pendientes y las nuevas", async () => {
    const w = new WorkerFalso();
    const c = new ClienteMaeOrg(w);
    const a = c.resaltar("x");
    c.terminar();
    expect(w.terminado).toBe(true);
    await expect(a).rejects.toThrow("se terminó");
    await expect(c.resaltar("y")).rejects.toThrow("se terminó");
  });

  it("si no se puede enviar (DataCloneError), rechaza y no deja la petición colgada", async () => {
    const w = new WorkerFalso();
    w.fallarAlEnviar = true;
    const c = new ClienteMaeOrg(w);
    await expect(c.resaltar("x")).rejects.toThrow("no se puede clonar");
    expect(c.enCurso).toBe(0);
  });
});
