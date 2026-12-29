// SPDX-License-Identifier: GPL-3.0-or-later
// Lo común de las pruebas de navegador: la página y mae-org en Node como referencia.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { expect, type Page } from "@playwright/test";
import type * as ModuloMaeOrg from "mae-org";
import type { ClienteMaeOrg } from "../../src/mae-org/cliente";
import type { pintorDeMarco } from "../../src/editor/vista-previa";
import type { cambiarModo } from "../../src/editor/formato-cm";
import type { EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { PedidoFormato } from "./pagina";

export interface Pruebas {
  cliente: ClienteMaeOrg;
  cargarAlterado(): Promise<string>;
  pintorDeMarco: typeof pintorDeMarco;
  tablas: { montar(texto: string): { vista: EditorView } };
  enlaces: {
    montar(
      texto: string,
      titulos: Record<string, string>,
    ): { vista: EditorView; pegar(t: string): void; soltar(url: string, pos: number): void };
  };
  filaRevision: { montar(respuesta: unknown, alPedir?: unknown): void };
  historial: {
    montar(
      paginas: Record<string, unknown>,
      negativa?: string,
      restoreKind?: string,
    ): {
      pedidas: unknown[];
      restauradas: { node: string; seq: number; baseSeq: number }[];
      cambiarYo(h: string): void;
      cambiarPrimera(pagina: unknown): void;
    };
  };
  formato: {
    montar(
      texto: string,
      inicial: boolean,
    ): {
      vista: EditorView;
      pedidos: PedidoFormato[];
      recargar(texto: string): void;
      barra: { pintar(activo: boolean, soloLectura: boolean): void };
      previa(): void;
    };
    cambiarModo: typeof cambiarModo;
    EditorSelection: typeof EditorSelection;
    EditorState: typeof EditorState;
    StateEffect: typeof StateEffect;
    nodos: {
      poner(nodos: { id: string; titulo: string; alias?: string[]; etiquetas?: string[] }[]): void;
    };
  };
}

export async function abrir(page: Page): Promise<void> {
  await page.goto("/pruebas/navegador/pagina.html");
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
}

// En el proceso de Playwright no hay alias de Vite: el cargador se importa por su ruta.
const vendor = new URL("../../vendor/mae-org/", import.meta.url);
const modulo = (await import(
  pathToFileURL(new URL("mae-org.mjs", vendor).pathname).href
)) as typeof ModuloMaeOrg;
export const maeOrgNode = modulo.instantiate(readFileSync(new URL("mae_org_wasm.wasm", vendor)));
