// SPDX-License-Identifier: GPL-3.0-or-later
// El explorador de quien solo lee (src/editor/explorador-publicado.ts): se llena de la lista publicada,
// y nunca se queda vacío por una petición que llegó tarde, falló o se dejó de querer.
import { describe, expect, it } from "vitest";
import { paginaPublicada, publishedFill } from "../../src/editor/explorador-publicado.ts";
import type { FilaPublicada } from "../../src/editor/publicada.ts";

const settle = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const s = { wanted: true, fills: [] as string[], fail: false, asked: [] as string[] };
  const f = publishedFill<string>({
    list: (kb) => {
      s.asked.push(kb);
      return s.fail ? Promise.reject(new Error("no")) : Promise.resolve(`lista de ${kb}`);
    },
    wanted: () => s.wanted,
    fill: (kb, l) => s.fills.push(`${kb}: ${l}`),
  });
  return { s, f };
}

describe("publishedFill", () => {
  it("se llena una vez; pedirla otra vez con el explorador lleno no hace nada", async () => {
    const { s, f } = setup();
    f.request("kb1");
    await settle();
    f.request("kb1");
    await settle();
    expect(s.fills).toEqual(["kb1: lista de kb1"]);
  });

  it("vaciado por la sesión (forget), se vuelve a llenar al pedirla", async () => {
    const { s, f } = setup();
    f.request("kb1");
    await settle();
    f.forget();
    f.request("kb1");
    await settle();
    expect(s.fills).toEqual(["kb1: lista de kb1", "kb1: lista de kb1"]);
  });

  it("si al llegar ya no toca, no se llena, y la próxima vez sí (no se queda marcada)", async () => {
    const { s, f } = setup();
    s.wanted = false;
    f.request("kb1");
    await settle();
    expect(s.fills).toEqual([]);
    s.wanted = true;
    f.request("kb1");
    await settle();
    expect(s.fills).toEqual(["kb1: lista de kb1"]);
  });

  it("si la lista falla, la próxima vez se pide otra vez", async () => {
    const { s, f } = setup();
    s.fail = true;
    f.request("kb1");
    await settle();
    s.fail = false;
    f.request("kb1");
    await settle();
    expect(s.asked).toEqual(["kb1", "kb1"]);
    expect(s.fills).toEqual(["kb1: lista de kb1"]);
  });

  it("otra KB: la suya", async () => {
    const { s, f } = setup();
    f.request("kb1");
    await settle();
    f.request("kb2");
    await settle();
    expect(s.fills).toEqual(["kb1: lista de kb1", "kb2: lista de kb2"]);
  });
});

describe("paginaPublicada: una fila de la lista publicada, para el explorador", () => {
  const fila = (properties: Record<string, string>): FilaPublicada => ({
    node_id: "reun",
    title: "Reuniones",
    tags: ["t"],
    revision: {
      revision_id: "r",
      doc_code: null,
      rev: null,
      state: "in_force",
      approved_at: null,
      in_force_at: null,
    },
    properties,
  });

  it("su tipo (:KIND:) y el orden de sus páginas (:CHILD_ORDER:), de su cajón", () => {
    expect(paginaPublicada(fila({ KIND: "index", CHILD_ORDER: "title-descending" }))).toEqual({
      id: "reun",
      titulo: "Reuniones",
      etiquetas: ["t"],
      tipo: "index",
      ordenHijas: "title-descending",
    });
  });

  it("sin ellas, sin los campos", () => {
    expect(paginaPublicada(fila({ PART_OF: "[[id:x]]" }))).toEqual({
      id: "reun",
      titulo: "Reuniones",
      etiquetas: ["t"],
    });
  });
});
