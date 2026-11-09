// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas: crea el Worker de mae-org como lo hará el editor y lo expone a Playwright.
import wasmUrl from "../../vendor/mae-org/mae_org_wasm.wasm?url";
import { cargarMaeOrg } from "../../src/mae-org/cargar";
import { ClienteMaeOrg } from "../../src/mae-org/cliente";
import { pintorDeMarco } from "../../src/editor/vista-previa";

const cliente = new ClienteMaeOrg(
  new Worker(new URL("../../src/mae-org/worker.ts", import.meta.url), { type: "module" }),
);

/** Carga mae-org en la página con un byte cambiado: tiene que fallar por la huella. */
async function cargarAlterado(): Promise<string> {
  const bytes = new Uint8Array(await (await fetch(wasmUrl)).arrayBuffer());
  bytes[1000] = (bytes[1000] ?? 0) ^ 0xff;
  try {
    await cargarMaeOrg(bytes.buffer);
    return "cargado";
  } catch (e) {
    return e instanceof Error ? e.name : String(e);
  }
}

Object.assign(globalThis, { pruebas: { cliente, cargarAlterado, pintorDeMarco } });
document.body.dataset["listo"] = "1";
