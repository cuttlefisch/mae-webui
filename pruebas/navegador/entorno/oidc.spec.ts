// SPDX-License-Identifier: GPL-3.0-or-later
// La entrada OIDC de punta a punta (ADR-0004, enmienda del 2026-11-15; ADR-0005), en Chromium y
// Firefox, contra el authentik de desarrollo (scripts/entorno.sh authentik) y un demonio de usar y
// tirar que admite sus tokens (MAE_WEB_OIDC=1): npm run test:navegador:oidc.
//
// Lo que prueba (mae-daemon 0.14.170, con la configuración de desarrollo/authentik.ts,
// configuracionDemonio):
// - Se entra con usuario, contraseña y TOTP (el código sale de la semilla, aquí) por la ventana del
//   proveedor; la sesión es de quien entró, y los tokens no están en ningún almacenamiento de la
//   página ni en su URL.
// - El token del proveedor vale en el escucha HTTPS: kb/query.my_kbs contesta 200. Sin vincular la
//   cuenta a una clave (Fase C de ADR-098), es de nadie: la lista sale vacía. Dos veces: la segunda,
//   con un token renovado.
// - /ws con una cuenta sin vincular: /ws/ticket la rechaza (403 identity_not_bound), y el editor
//   termina con un mensaje claro, sin reconectar. Con una fuera del grupo del demonio (usuario3), lo mismo
//   con group_required (la puerta del demonio, oauth.allowed_groups). Lo que pasa con una vinculada,
//   en oidc-vinculada.spec.ts.
// - usuario2, fuera de grupo-prueba-editores, no pasa la puerta del proveedor.
// - Sin PKCE S256, el proveedor no autoriza.
// - Una sesión sin segundo factor (una entrada solo con contraseña: amr ["pwd"]) no se acepta: la
//   página pide volver a entrar.
// - Salir revoca el token de renovación en el proveedor y cierra su sesión.
// - Los tipos de concesión: el cliente solo admite el código de autorización y la renovación.
import { expect, test } from "@playwright/test";
import { akShell, CLIENTE, emisor, type Usuario } from "../../../desarrollo/authentik.ts";
import { MENSAJE_SIN_SEGUNDO_FACTOR } from "../../../src/editor/oidc.ts";
import { NEGATIVAS_TERMINALES } from "../../../src/editor/transporte-c.ts";
import {
  abrirEntrada,
  AUTHENTIK,
  campo,
  cuentaDe,
  desvincular,
  entrar,
  INDICE,
  rellenarEntrada,
} from "./oidc-comun.ts";

// Entrar lleva su tiempo (la ventana de authentik y, a veces, esperar al paso TOTP siguiente: authentik
// no acepta dos veces el mismo).
test.describe.configure({ mode: "serial", timeout: 120_000 });

/** Cuántos tokens de renovación vivos (sin revocar) tiene `u` en el proveedor (ak shell). */
async function renovacionesVivas(u: Usuario): Promise<number> {
  const r = await akShell(
    [
      "from authentik.providers.oauth2.models import RefreshToken",
      `n = RefreshToken.objects.filter(user__username='${u}', provider__name='mae-web', revoked=False).count()`,
      "print('vivas=' + str(n))",
      "",
    ].join("\n"),
  );
  const m = /vivas=(\d+)/.exec(r);
  if (!m) throw new Error("ak shell no dijo cuántas");
  return Number(m[1]);
}

test("usuario1 entra con contraseña y TOTP: la sesión es suya, con su grupo; los tokens no están en la página", async ({
  page,
  context,
}) => {
  await entrar(page, context, "usuario1");
  await expect(page.locator("#sesion-estado")).toHaveText("dentro: Usuario 1 (pruebas)");
  // Nada en el almacenamiento de la página, ni el código en la URL ni en el historial.
  const guardado = await page.evaluate(async () => ({
    local: localStorage.length,
    sesion: sessionStorage.length,
    bases: (await indexedDB.databases()).length,
    cookies: document.cookie,
    url: location.href,
  }));
  expect(guardado).toEqual({
    local: 0,
    sesion: 0,
    bases: 0,
    cookies: "",
    url: expect.not.stringMatching(/code=|state=/) as unknown as string,
  });
});

test("kb/query.my_kbs por el escucha HTTPS con el token del proveedor: 200, y sin vincular, ninguna KB; otra vez con un token renovado", async ({
  page,
  context,
}) => {
  await desvincular(await cuentaDe("usuario1"));
  await entrar(page, context, "usuario1");
  const lista = page.locator("#mis-kbs");
  await expect(lista).toHaveAttribute("data-estado", "lista", { timeout: 30_000 });
  await expect(lista).toHaveAttribute("data-veces", "1");
  await expect(lista.locator("li")).toHaveCount(0);
  // La segunda pide un token nuevo: la renovación (refresh_token, con rotación) contra authentik.
  await page.locator("#mis-kbs-otra-vez").click();
  await expect(lista).toHaveAttribute("data-veces", "2", { timeout: 30_000 });
  await expect(lista).not.toHaveAttribute("data-error", /.*/);
  await expect(lista.locator("li")).toHaveCount(0);
});

test("/ws con una cuenta sin vincular: /ws/ticket la rechaza (403 identity_not_bound), y el editor termina con su mensaje, sin reconectar", async ({
  page,
  context,
}) => {
  await desvincular(await cuentaDe("usuario1"));
  await entrar(page, context, "usuario1");
  // El proveedor del editor intenta conectar con un token de la sesión, y el demonio no lo admite: la
  // sesión termina con el mensaje (no reconecta: reconectar no lo arregla).
  await expect(page.locator("#estado")).toHaveText(
    `bloqueado: ${String(NEGATIVAS_TERMINALES["identity_not_bound"])} (/ws/ticket: 403 identity_not_bound)`,
    { timeout: 30_000 },
  );
});

test("/ws con una cuenta fuera del grupo del demonio (usuario3: pasa la puerta de authentik, no la del demonio): 403 group_required, y el editor termina con su mensaje", async ({
  page,
  context,
}) => {
  await entrar(page, context, "usuario3");
  await expect(page.locator("#sesion-estado")).toHaveText("dentro: Usuario 3 (pruebas)");
  await expect(page.locator("#estado")).toHaveText(
    `bloqueado: ${String(NEGATIVAS_TERMINALES["group_required"])} (/ws/ticket: 403 group_required)`,
    { timeout: 30_000 },
  );
  // Y kb/query.*, también: la puerta del demonio está en cada ruta del escucha.
  const lista = page.locator("#mis-kbs");
  await expect(lista).toHaveAttribute("data-error", /group_required/, { timeout: 30_000 });
});

test("usuario2, fuera de grupo-prueba-editores, no pasa la puerta del proveedor: no hay sesión", async ({
  page,
  context,
}) => {
  await page.goto(INDICE);
  const v = await abrirEntrada(page, context);
  await rellenarEntrada(v, "usuario2", true);
  await expect(v.getByText(/permission denied|access denied|denied/i).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "fuera");
});

test("sin PKCE S256 el proveedor no autoriza, ni a quien está en el grupo", async ({
  page,
  context,
}) => {
  await entrar(page, context, "usuario1");
  // La sesión de authentik ya está abierta: sin code_challenge, la política de la aplicación lo niega.
  const u = new URL(`${AUTHENTIK}/application/o/authorize/`);
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: CLIENTE,
    redirect_uri: `${new URL(page.url()).origin}/src/editor/vuelta.html`,
    scope: "openid",
    state: "prueba-sin-pkce",
  })) {
    u.searchParams.set(k, v);
  }
  const otra = await context.newPage();
  const vueltas: string[] = [];
  otra.on("request", (q) => {
    if (q.url().includes("/src/editor/vuelta.html")) vueltas.push(q.url());
  });
  await otra.goto(u.href);
  await expect(otra.getByText(/permission denied|access denied|denied/i).first()).toBeVisible({
    timeout: 30_000,
  });
  expect(vueltas).toEqual([]);
});

test("una sesión sin segundo factor (amr sin «mfa») no se acepta: la página pide volver a entrar", async ({
  page,
  context,
}) => {
  // usuario1 entra en authentik por la entrada de pruebas sin segundo factor…
  const p = await context.newPage();
  await p.goto(`${AUTHENTIK}/if/flow/mae-web-pruebas-sin-segundo-factor/`);
  await rellenarEntrada(p, "usuario1", false);
  // Con la sesión abierta, authentik lleva a su interfaz de usuario.
  await expect(p).toHaveURL(/\/if\/user\//, { timeout: 30_000 });
  // …y después autoriza mae-web: no le pide nada más (ya tiene sesión), y el token trae amr ["pwd"].
  await p.close();
  // La página, delante (Firefox no deja abrir ventanas desde una pestaña de fondo), y lista.
  await page.bringToFront();
  await page.goto(INDICE);
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "fuera");
  await page.locator("#entrar").click();
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "sin-segundo-factor", {
    timeout: 30_000,
  });
  await expect(page.locator("#sesion-aviso")).toHaveText(MENSAJE_SIN_SEGUNDO_FACTOR);
  // Y el editor no conecta con ella.
  await expect(page.locator("#estado")).toHaveText(/^sin-conexion: /, { timeout: 30_000 });
  await expect(page.locator("#estado")).not.toHaveText(/issuer_not_supported/);
});

test("salir revoca el token de renovación en el proveedor y cierra su sesión", async ({
  page,
  context,
}) => {
  await entrar(page, context, "usuario1");
  const antes = await renovacionesVivas("usuario1");
  expect(antes).toBeGreaterThan(0);
  const ventana = context.waitForEvent("page");
  await page.locator("#salir").click();
  const salida = await ventana;
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "fuera");
  // El proveedor cerró su sesión y volvió a vuelta.html, que cerró la ventana.
  await expect(page.locator("#sesion")).toHaveAttribute("data-proveedor", "fuera", {
    timeout: 30_000,
  });
  await expect.poll(() => salida.isClosed(), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => renovacionesVivas("usuario1"), { timeout: 15_000 }).toBe(antes - 1);
  // La sesión del proveedor se cerró: entrar otra vez pide el usuario.
  const v = await abrirEntrada(page, context);
  await expect(campo(v, "uidField")).toBeVisible({ timeout: 30_000 });
  await v.close();
});

test("el cliente solo admite el código de autorización y la renovación (authentik 2026.8: grant_types por proveedor)", async ({
  browserName,
}) => {
  test.skip(browserName !== "chromium", "sin navegador: una vez basta");
  const token = `${AUTHENTIK}/application/o/token/`;
  for (const grant of [
    "client_credentials",
    "password",
    "urn:ietf:params:oauth:grant-type:device_code",
    "urn:ietf:params:oauth:grant-type:token-exchange",
  ]) {
    const r = await fetch(token, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: grant, client_id: CLIENTE, username: "usuario1" }),
    });
    expect([r.status, ((await r.json()) as { error?: string }).error], grant).toEqual([
      400,
      "invalid_grant",
    ]);
  }
  // El de dispositivo, también en su punto de entrada.
  const d = await fetch(`${AUTHENTIK}/application/o/device/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENTE }),
  });
  expect(d.status).toBeGreaterThanOrEqual(400);
  // Implícito e híbrido, al autorizar: no se da ningún token.
  for (const tipo of ["id_token token", "code id_token"]) {
    const u = new URL(`${AUTHENTIK}/application/o/authorize/`);
    u.searchParams.set("response_type", tipo);
    u.searchParams.set("client_id", CLIENTE);
    u.searchParams.set("redirect_uri", "http://127.0.0.1:1/");
    u.searchParams.set("scope", "openid");
    const r = await fetch(u, { redirect: "manual" });
    expect(r.headers.get("location") ?? "", tipo).not.toMatch(/access_token|id_token=/);
  }
  expect(emisor()).toMatch(/^http:\/\/localhost:\d+\/application\/o\/mae-web\/$/);
});
