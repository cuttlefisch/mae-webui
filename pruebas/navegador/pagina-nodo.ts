// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas de la lectura de una página (la plantilla t-nodo de app.html en el marco de la
// carcasa, con vista-lectura.ts y meta-pagina.ts), sin demonio: lo que en la aplicación llega tarde
// (la presencia, un aviso, las fechas de MAE) lo hace llegar la prueba cuando quiere.
import { EditorView } from "@codemirror/view";
import "../../src/editor/confianza";
import "../../src/componentes/web-awesome";
import appHtml from "../../src/editor/app.html?raw";
import { textoDePresentes } from "../../src/editor/estado-conexion";
import { montarMetaPagina } from "../../src/editor/meta-pagina";
import type { NodoEnPestana } from "../../src/editor/pestana";
import { montarLectura } from "../../src/editor/vista-lectura";

/** Lo que la prueba hace llegar después de que «Editar» se active. */
export interface PruebasNodo {
  presencia(nombre: string): void;
  aviso(texto: string): void;
  fechas(): void;
}

const carcasa = new DOMParser().parseFromString(appHtml, "text/html");
const marco = carcasa.querySelector(".marco");
const plantilla = carcasa.querySelector<HTMLTemplateElement>("template#t-nodo");
if (!marco || !plantilla) throw new Error("app.html no tiene .marco y t-nodo");
document.body.replaceChildren(document.adoptNode(marco));
const centro = document.getElementById("vista") as HTMLElement;
centro.replaceChildren(document.importNode(plantilla.content, true));
const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

const lectura = montarLectura(centro, "n1");
let responder: (r: unknown) => void = () => undefined;
montarMetaPagina(
  el("meta-pagina"),
  { id: "n1", propiedades: () => [], conjunto: () => [] } as unknown as NodoEnPestana,
  { kb: "demo", language: "es", read: () => new Promise((r) => (responder = r)) },
);
lectura.abierta(new EditorView({ doc: "* Un apartado\n", parent: el("editor") }));

const pruebasNodo: PruebasNodo = {
  presencia(nombre) {
    el("presentes").textContent = textoDePresentes([nombre], "es");
  },
  aviso(texto) {
    el("modo").textContent = texto;
  },
  fechas() {
    responder({ created_at: "2026-09-28T10:00:00Z", modified_at: "2026-11-24T10:00:00Z" });
  },
};
Object.assign(globalThis, { pruebasNodo });
document.body.dataset["listo"] = "1";
