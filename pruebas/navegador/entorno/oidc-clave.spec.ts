// SPDX-License-Identifier: GPL-3.0-or-later
// La página de la clave de punta a punta (ADR-0017), contra el authentik de desarrollo y un demonio de
// usar y tirar con la configuración del despliegue de ejemplo (identity_binding_enabled, ws_accept_bound_idp):
// npm run test:navegador:oidc, en Chromium y Firefox.
//
// usuario1 entra en la página de la clave (contraseña y TOTP), genera su clave en el navegador, la vincula
// por prueba de posesión (POST /identity/challenge, la firma de mae-crypto en el navegador,
// POST /identity/bind; la tabla del demonio dice bound_by proof), guarda la copia y la olvida, y
// ningún almacén del origen tiene nada. El propietario de una KB (editor-a, por mTLS) da de alta su
// huella; el editor, en otra pestaña con la misma sesión (el mismo SharedWorker), entra por /ws como
// esa clave y edita, y lo escrito está en el demonio. Y lo que no: otra clave para la misma cuenta
// choca (409 binding_conflict), y la copia no abre con otra frase ni alterada; con la suya, da la
// misma huella.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import * as Y from "yjs";
import { abrirComo, huellaEditor } from "../../../desarrollo/entorno.ts";
import {
  aplicarBase64,
  cuerpoDe,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
} from "../../../src/demonio/kb.ts";
import { cuentaDe, desvincular, entrar, vinculaciones } from "./oidc-comun.ts";

test.describe.configure({ mode: "serial", timeout: 240_000 });

const kb = `clave-${randomBytes(4).toString("hex")}`;
// Una frase sintética de la prueba: no se imprime ni sale de aquí más que a la página.
const FRASE = "frase sintetica de la prueba de punta a punta";

/** Una KB de editor-a con un nodo, y la clave `huella` como editora. */
async function crearKb(nombre: string, huella: string): Promise<void> {
  const a = await abrirComo("editor-a");
  try {
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const nodo = { id: "n1", titulo: "Uno", cuerpo: "* Uno\n", creado: "0" };
    await a.pedir("kb/share", {
      kb_id: nombre,
      name: nombre,
      creator: "editor-a",
      collection_state: estadoBase64(docColeccion(nombre, "editor-a", [nodo], id)),
      nodes: [{ id: "n1", state: estadoBase64(docNodo(nodo, id)) }],
    });
    await a.pedir("kb/add_member", {
      kb_id: nombre,
      member: huella,
      role: "editor",
      label: "usuario1",
    });
  } finally {
    a.cerrar();
  }
}

/** El cuerpo de un nodo según el demonio, leído por mTLS como editor-a. */
async function enElDemonio(nombre: string, nodo: string): Promise<string> {
  const c = await abrirComo("editor-a");
  try {
    const r = (await c.pedir("kb/node_fetch", { kb_id: nombre, node_id: nodo })) as {
      state: string;
    };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    return cuerpoDe(doc);
  } finally {
    c.cerrar();
  }
}

const boton = (page: Page, nombre: string) =>
  page.getByRole("button", { name: nombre, exact: true });

test("usuario1 genera su clave en el navegador, la vincula por prueba de posesión, guarda la copia y la olvida; el editor entra por /ws como esa clave y edita; otra clave choca; la copia con otra frase o alterada no abre", async ({
  page,
  context,
}, info) => {
  const cuenta = await cuentaDe("usuario1");
  await desvincular(cuenta);
  const nombre = `${kb}-${info.project.name}`;
  const consulta = `editor=usuario1&kb=${nombre}`;
  try {
    await entrar(page, context, "usuario1", `/src/editor/clave.html?${consulta}`);
    const estado = page.getByRole("status");
    const alerta = page.getByRole("alert");

    // Generar y vincular.
    await boton(page, "Generar la clave").click();
    await expect(estado).toContainText("Clave generada");
    const huella = (await page.locator("#clave-huella").textContent()) ?? "";
    expect(huella).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    await boton(page, "Vincular a mi cuenta").click();
    await expect(estado).toContainText("Clave vinculada", { timeout: 30_000 });
    expect(
      (await vinculaciones())
        .filter((v) => v.issuer === cuenta.iss && v.subject === cuenta.sub)
        .map((v) => [v.fingerprint, v.bound_by]),
    ).toEqual([[huella, "proof"]]);

    // La copia, y olvidar.
    await page.getByLabel("Frase de la copia").fill(FRASE);
    await page.getByLabel("Repite la frase").fill(FRASE);
    const descarga = page.waitForEvent("download");
    await boton(page, "Descargar la copia").click();
    const fichero = info.outputPath("copia.json");
    await (await descarga).saveAs(fichero);
    await page.getByLabel("He guardado la copia y sé su frase").check();
    await boton(page, "Olvidar la clave").click();
    await expect(estado).toContainText("Clave olvidada");
    // Con la página de verdad y su SharedWorker (el mismo origen): ningún almacén tiene nada.
    expect(
      await page.evaluate(async () => ({
        local: localStorage.length,
        sesion: sessionStorage.length,
        bases: (await indexedDB.databases()).length,
        caches: typeof caches === "undefined" ? 0 : (await caches.keys()).length,
      })),
    ).toEqual({ local: 0, sesion: 0, bases: 0, caches: 0 });

    // El propietario da de alta la huella; el editor, con la misma sesión, edita por /ws.
    await crearKb(nombre, huella);
    const editor = await context.newPage();
    await editor.goto(`/src/editor/editor.html?${consulta}&nodo=n1`);
    await expect(editor.locator("#sesion")).toHaveAttribute("data-estado", "dentro");
    await expect(editor.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
      timeout: 30_000,
    });
    await editor.locator(".cm-content").click();
    await editor.keyboard.press("ControlOrMeta+End");
    await editor.keyboard.insertText("con la clave de la página. ");
    await expect
      .poll(() => enElDemonio(nombre, "n1"), { timeout: 30_000 })
      .toContain("con la clave de la página. ");
    await editor.close();

    // Otra clave para la misma cuenta: el demonio no la vincula (solo un administrador desvincula).
    await boton(page, "Generar la clave").click();
    await expect(estado).toContainText("Clave generada");
    await boton(page, "Vincular a mi cuenta").click();
    await expect(alerta).toContainText("(409 binding_conflict)", { timeout: 30_000 });
    await expect(alerta).toContainText("Tu cuenta ya está vinculada a otra clave");
    await boton(page, "Descartar la clave sin copia").click();
    await expect(estado).toContainText("Clave descartada");
    expect(
      (await vinculaciones())
        .filter((v) => v.issuer === cuenta.iss && v.subject === cuenta.sub)
        .map((v) => v.fingerprint),
    ).toEqual([huella]);

    // La copia: con otra frase, no; alterada, no; con la suya, la misma huella.
    const abrirCopia = async (ruta: string, f: string) => {
      await page.getByLabel("Fichero de la copia").setInputFiles(ruta);
      await page.getByLabel("Frase", { exact: true }).fill(f);
      await boton(page, "Abrir la copia").click();
    };
    await abrirCopia(fichero, `${FRASE} otra`);
    await expect(alerta).toContainText("La frase no abre esta copia");
    const sobre = JSON.parse(readFileSync(fichero, "utf8")) as Record<string, unknown>;
    const ct = Buffer.from(String(sobre["ct"]), "base64");
    ct[5] = (ct[5] ?? 0) ^ 0x01;
    const alterada = info.outputPath("alterada.json");
    writeFileSync(alterada, JSON.stringify({ ...sobre, ct: ct.toString("base64") }));
    await abrirCopia(alterada, FRASE);
    await expect(alerta).toContainText("o la copia está alterada");
    await abrirCopia(fichero, FRASE);
    await expect(estado).toContainText("Copia abierta");
    await expect(page.locator("#clave-huella")).toHaveText(huella);
  } finally {
    await desvincular(cuenta);
  }
});
