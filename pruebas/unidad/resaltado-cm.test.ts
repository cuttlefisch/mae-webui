// SPDX-License-Identifier: GPL-3.0-or-later
// El resaltado en CodeMirror (src/editor/resaltado-cm.ts), sin DOM: el resultado de mae-org es del
// texto que se le pidió; si mientras tanto se escribió, las decoraciones se mueven con lo escrito, y
// se pide otra vez. Una petición a la vez.
import { ChangeSet, Text } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import type { Decoracion } from "../../src/mae-org/resaltado.ts";
import { ControlResaltado } from "../../src/editor/resaltado-cm.ts";

function marcas(conjunto: DecorationSet | undefined, texto: string): string[] {
  const r: string[] = [];
  conjunto?.between(0, texto.length, (desde, hasta, d) => {
    r.push(`${String((d.spec as { class?: unknown }).class)}:${texto.slice(desde, hasta)}`);
  });
  return r;
}

/** Un resaltador que contesta cuando la prueba quiere, y que dice qué textos se le pidieron. */
function resaltadorAMano() {
  const pedidos: { texto: string; contestar: (d: Decoracion[]) => void }[] = [];
  const resaltar = (texto: string) =>
    new Promise<Decoracion[]>((contestar) => {
      pedidos.push({ texto, contestar });
    });
  return { pedidos, resaltar };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("ControlResaltado", () => {
  it("lo escrito mientras se analiza mueve las decoraciones con ello, y se pide otra vez", async () => {
    let doc = Text.of(["Texto *negrita*."]);
    const puestas: DecorationSet[] = [];
    const { pedidos, resaltar } = resaltadorAMano();
    const control = new ControlResaltado(
      resaltar,
      () => ({ texto: doc.toString(), longitud: doc.length }),
      (d) => puestas.push(d),
    );
    control.iniciar();
    expect(pedidos.map((p) => p.texto)).toEqual(["Texto *negrita*."]);
    // Mientras mae-org analiza, se escribe dos veces.
    for (const [desde, insertar] of [
      [0, "¡Hola! "],
      [13, "con "],
    ] as const) {
      const c = ChangeSet.of({ from: desde, insert: insertar }, doc.length, "\n");
      doc = c.apply(doc);
      control.actualizar(true, c);
    }
    // Una a la vez: no se ha pedido otra.
    expect(pedidos).toHaveLength(1);
    pedidos[0]?.contestar([{ desde: 6, hasta: 15, clase: "org-bold" }]);
    await tick();
    expect(marcas(puestas[0], doc.toString())).toEqual(["org-bold:*negrita*"]);
    // Y se pide otra vez, ya con el texto de ahora.
    expect(pedidos.map((p) => p.texto)).toEqual([
      "Texto *negrita*.",
      "¡Hola! Texto con *negrita*.",
    ]);
  });

  it("sin cambios no pide más; un cambio que no toca el texto, tampoco", async () => {
    const doc = Text.of(["abc"]);
    const { pedidos, resaltar } = resaltadorAMano();
    const control = new ControlResaltado(
      resaltar,
      () => ({ texto: doc.toString(), longitud: doc.length }),
      () => undefined,
    );
    control.iniciar();
    pedidos[0]?.contestar([]);
    await tick();
    control.actualizar(false, ChangeSet.empty(3));
    await tick();
    expect(pedidos).toHaveLength(1);
  });

  it("destruido, no pone nada ni pide más", async () => {
    const doc = Text.of(["abc"]);
    const puestas: DecorationSet[] = [];
    const { pedidos, resaltar } = resaltadorAMano();
    const control = new ControlResaltado(
      resaltar,
      () => ({ texto: doc.toString(), longitud: doc.length }),
      (d) => puestas.push(d),
    );
    control.iniciar();
    control.destruir();
    control.actualizar(true, ChangeSet.empty(3));
    pedidos[0]?.contestar([{ desde: 0, hasta: 1, clase: "x" }]);
    await tick();
    expect(puestas).toEqual([]);
    expect(pedidos).toHaveLength(1);
  });
});
