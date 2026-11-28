// SPDX-License-Identifier: GPL-3.0-or-later
// Los enlaces al pegar y al soltar (src/editor/enlaces-pegar.ts; reglas d y e).
import { describe, expect, it } from "vitest";
import {
  destinoDeDireccion,
  destinoOrg,
  encabezadoDeCustomId,
  sitioProhibido,
  textoPorOmision,
} from "../../src/editor/enlaces-pegar.ts";

const O = "https://mae.ejemplo";
const ID = "5f0c2a9e-8d1b-4c3e-9a7f-2b6d4e8c1a03";
const H = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("destinoDeDireccion y destinoOrg (la regla e; las formas del repositorio)", () => {
  it("la dirección de una página de esta KB, del lector o del editor: id:<página>", () => {
    const d = destinoDeDireccion(`${O}/kb/kb1/${ID}`, O, "kb1");
    expect(d).toEqual({ pagina: ID });
    expect(destinoOrg(d ?? { pagina: "" }, "otra")).toBe(`id:${ID}`);
    expect(destinoDeDireccion(`${O}/_/editor/kb1/nodo/${ID.toUpperCase()}/`, O, "kb1")).toEqual({
      pagina: ID,
    });
  });
  it("un encabezado con :CUSTOM_ID: (#cid-…): #<cid> en la misma página, id:<página>::#<cid> en otra", () => {
    const d = destinoDeDireccion(`${O}/kb/kb1/${ID}#cid-${H}`, O, "kb1");
    expect(d).toEqual({ pagina: ID, ancla: { tipo: "cid", valor: H } });
    expect(destinoOrg(d ?? { pagina: "" }, ID)).toBe(`#${H}`);
    expect(destinoOrg(d ?? { pagina: "" }, "otra")).toBe(`id:${ID}::#${H}`);
  });
  it("un encabezado con :ID: (#id-…): id:<su uuid>", () => {
    const d = destinoDeDireccion(`${O}/kb/kb1/${ID}#id-${H}`, O, "kb1");
    expect(destinoOrg(d ?? { pagina: "" }, ID)).toBe(`id:${H}`);
  });
  it("otra KB, otro sitio, otra ruta o algo que no es una dirección: null (se pega tal cual)", () => {
    expect(destinoDeDireccion(`${O}/kb/otra/${ID}`, O, "kb1")).toBeNull();
    expect(destinoDeDireccion(`https://otro.ejemplo/kb/kb1/${ID}`, O, "kb1")).toBeNull();
    expect(destinoDeDireccion(`${O}/kb/kb1/no-es-un-id`, O, "kb1")).toBeNull();
    expect(destinoDeDireccion("texto con espacios", O, "kb1")).toBeNull();
  });
  it("el texto de un encabezado por su :CUSTOM_ID:", () => {
    const doc = [
      "* TODO Dónde está cada cosa :guia:",
      ":PROPERTIES:",
      `:CUSTOM_ID: ${H}`,
      ":END:",
      "x",
    ].join("\n");
    expect(encabezadoDeCustomId(doc, H)).toBe("Dónde está cada cosa");
    expect(encabezadoDeCustomId(doc, ID)).toBeNull();
  });
});

describe("textoPorOmision: solo lo que quien edita ya puede leer", () => {
  const titulos = new Map([[ID, "La otra página"]]);
  const base = {
    seleccion: "",
    actual: "pagina-actual",
    doc: ["* Aquí", ":PROPERTIES:", `:CUSTOM_ID: ${H}`, ":END:"].join("\n"),
    titulo: (p: string) => titulos.get(p),
    direccion: `${O}/kb/kb1/${ID}`,
  };
  it("lo seleccionado, primero", () => {
    expect(textoPorOmision({ pagina: ID }, { ...base, seleccion: "esto" })).toBe("esto");
  });
  it("una página de su índice: su título; un encabezado de la misma página: su texto", () => {
    expect(textoPorOmision({ pagina: ID }, base)).toBe("La otra página");
    expect(
      textoPorOmision({ pagina: "pagina-actual", ancla: { tipo: "cid", valor: H } }, base),
    ).toBe("Aquí");
  });
  it("una página que no puede leer (no está en su índice): la dirección, nunca un título", () => {
    const oculta = "11111111-2222-4333-8444-555555555555";
    const direccion = `${O}/kb/kb1/${oculta}`;
    expect(textoPorOmision({ pagina: oculta }, { ...base, direccion })).toBe(direccion);
  });
});

describe("sitioProhibido (la regla d)", () => {
  const doc = [
    "* Título",
    ":PROPERTIES:",
    ":CUSTOM_ID: ancla",
    ":END:",
    `Ver [[id:${ID}][la otra]] y sigue.`,
    ":ID: algo",
  ].join("\n");
  const en = (frag: string, desfase = 0) => doc.indexOf(frag) + desfase;
  it("dentro de los [[…]] de un enlace, no; en sus bordes, sí", () => {
    expect(sitioProhibido(doc, en("la otra"))).toBe("dentro-de-un-enlace");
    expect(sitioProhibido(doc, en("[[id:"))).toBeNull();
    expect(sitioProhibido(doc, en("]] y", 2))).toBeNull();
  });
  it("en un cajón (de :PROPERTIES: a :END:) o en una línea de ancla, no", () => {
    expect(sitioProhibido(doc, en(":PROPERTIES:", 3))).toBe("en-un-cajon");
    expect(sitioProhibido(doc, en(":END:", 2))).toBe("en-un-cajon");
    expect(sitioProhibido(doc, en(":CUSTOM_ID:", 4))).toBe("en-una-ancla");
    expect(sitioProhibido(doc, en(":ID: algo", 3))).toBe("en-una-ancla");
  });
  it("en el texto normal, antes y después del cajón, sí", () => {
    expect(sitioProhibido(doc, en("Título", 2))).toBeNull();
    expect(sitioProhibido(doc, en("Ver"))).toBeNull();
    expect(sitioProhibido(doc, en("sigue"))).toBeNull();
  });
});
