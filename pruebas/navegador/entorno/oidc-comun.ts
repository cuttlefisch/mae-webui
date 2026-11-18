// SPDX-License-Identifier: GPL-3.0-or-later
// Lo común de las pruebas de la entrada OIDC contra el authentik de desarrollo (oidc.spec.ts y
// oidc-vinculada.spec.ts; npm run test:navegador:oidc): entrar por la página, entrar desde la prueba
// (el código de autorización con PKCE S256, para tener el token en Node), renovar, y la tabla de
// vinculaciones del demonio (`mae-daemon binding`, la CLI del operador).
//
// Los tokens y las contraseñas no salen de aquí: ni a la terminal, ni a un registro, ni a los
// argumentos de un proceso, ni al mensaje de una aserción que falla (se compara lo que se deriva de
// ellos, nunca el token).
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import {
  akShell,
  CLIENTE,
  codigoNuevo,
  emisor,
  puertoAuthentik,
  secretosDe,
  type Usuario,
} from "../../../desarrollo/authentik.ts";
import { huellaEditor, type Identidad } from "../../../desarrollo/entorno.ts";
import { origenVite } from "../../../desarrollo/ws.ts";
import { ALCANCES } from "../../../src/editor/oidc.ts";

export const AUTHENTIK = `http://localhost:${String(puertoAuthentik())}`;
export const INDICE = "/src/editor/indice.html?kb=demo&editor=editor-a";

/** Un campo de authentik (los suyos, no las copias ocultas para los gestores de contraseñas). */
export const campo = (p: Page, nombre: string) =>
  p.locator(`input.pf-c-form-control[name="${nombre}"]`);

/** Rellena la entrada de authentik en `p` (la ventana): usuario, contraseña y, si `totp`, el código. */
export async function rellenarEntrada(p: Page, u: Usuario, totp: boolean): Promise<void> {
  const s = secretosDe(u);
  await campo(p, "uidField").fill(u);
  await campo(p, "uidField").press("Enter");
  await campo(p, "password").fill(s.contrasena);
  await campo(p, "password").press("Enter");
  if (totp) {
    await campo(p, "code").fill(await codigoNuevo(u));
    await campo(p, "code").press("Enter");
  }
}

/**
 * Abre la ventana de entrar desde la página (el clic en «Entrar»), cuando la página ya sabe que no hay
 * sesión (data-estado «fuera»).
 */
export async function abrirEntrada(page: Page, ctx: BrowserContext): Promise<Page> {
  // Se pulsa en un estado conocido: la página ya sabe que no hay sesión. Antes, la respuesta del
  // SharedWorker a sesion/hola escribía «fuera» delante del botón y lo corría, y un clic en ese
  // momento caía en la cabecera (medido en Firefox: el clic, en HEADER 2 ms después del estado, y
  // window.open sin llamar). Ahora el botón no se mueve (montarSesion en src/editor/sesion.ts;
  // pruebas/navegador/sesion.spec.ts), pero pulsar antes de saber el estado seguiría siendo una
  // carrera con lo que conteste el SharedWorker.
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "fuera");
  const ventana = ctx.waitForEvent("page");
  await page.locator("#entrar").click();
  return ventana;
}

/** Entra como `u` desde la página `url` (la del índice, si no), con contraseña y TOTP. */
export async function entrar(
  page: Page,
  ctx: BrowserContext,
  u: Usuario,
  url = INDICE,
): Promise<void> {
  await page.goto(url);
  const v = await abrirEntrada(page, ctx);
  await rellenarEntrada(v, u, true);
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "dentro", {
    timeout: 30_000,
  });
}

/** Las reclamaciones de un JWT (sin verificar: solo para leer iss, sub, grupos y plazos). */
export function reclamaciones(jwt: string): Record<string, unknown> {
  const partes = jwt.split(".");
  if (partes.length !== 3) throw new Error("no es un JWT");
  return JSON.parse(Buffer.from(partes[1] ?? "", "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
}

/**
 * Los tokens de una cuenta del proveedor, en la memoria de la prueba. `acceso()` da uno nuevo cada vez
 * (el primero, el de la entrada; después, de la renovación, con rotación), como la FuenteDeToken del
 * SharedWorker: cada /ws/ticket y cada session/renew, con uno recién emitido.
 */
export interface CuentaProveedor {
  readonly iss: string;
  readonly sub: string;
  /** Las reclamaciones del primer token de acceso (grupos, plazos). */
  readonly primero: Record<string, unknown>;
  acceso(): Promise<string>;
}

const vuelta = () => `${origenVite()}/src/editor/vuelta.html`;

/** Una petición al punto de token de authentik; lo que vuelve, sin el cuerpo si falla. */
async function puntoDeToken(campos: Record<string, string>): Promise<Record<string, unknown>> {
  const r = await fetch(`${AUTHENTIK}/application/o/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(campos),
  });
  const cuerpo = (await r.json()) as Record<string, unknown>;
  if (r.status !== 200) {
    const e = typeof cuerpo["error"] === "string" ? cuerpo["error"] : "?";
    throw new Error(`el punto de token contestó ${String(r.status)} (${e})`);
  }
  return cuerpo;
}

/**
 * Entra como `u` desde la prueba: el código de autorización con PKCE S256 (verificador, state y nonce
 * de aquí), por la entrada de authentik en un contexto nuevo (con contraseña y TOTP), y el código por
 * los tokens. La prueba se queda el código de la URL de la vuelta. `alcances`, los del editor si no se
 * dicen otros (sin «mae-daemon», el token no lleva la audiencia del demonio).
 */
export async function entrarDesdeLaPrueba(
  browser: Browser,
  u: Usuario,
  alcances: readonly string[] = ALCANCES,
): Promise<CuentaProveedor> {
  const verificador = randomBytes(32).toString("base64url");
  const estado = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const autorizar = new URL(`${AUTHENTIK}/application/o/authorize/`);
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: CLIENTE,
    redirect_uri: vuelta(),
    scope: alcances.join(" "),
    state: estado,
    nonce,
    code_challenge: createHash("sha256").update(verificador).digest("base64url"),
    code_challenge_method: "S256",
  })) {
    autorizar.searchParams.set(k, v);
  }
  const ctx = await browser.newContext();
  let codigo: string | undefined;
  try {
    // La vuelta llega por una redirección de authentik, que page.route no intercepta (solo ve la
    // primera petición): se lee de los eventos de petición. vuelta.html no cambia el código por nada
    // (eso lo hace el SharedWorker, que aquí no hay).
    ctx.on("request", (r) => {
      if (!r.url().startsWith(`${vuelta()}?`)) return;
      const q = new URL(r.url()).searchParams;
      if (q.get("state") === estado) codigo = q.get("code") ?? undefined;
    });
    const p = await ctx.newPage();
    await p.goto(autorizar.href);
    await rellenarEntrada(p, u, true);
    // Si no vuelve: dónde se quedó la entrada (la ruta, sin la consulta, donde van el código y el
    // state) y lo que dice authentik (sin campos: ni contraseña ni código).
    try {
      await expect.poll(() => codigo !== undefined, { timeout: 30_000 }).toBe(true);
    } catch {
      const dice = (
        await p
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(0, 300);
      throw new Error(
        `la entrada de ${u} no volvió con el código (se quedó en ${new URL(p.url()).pathname}: ${dice})`,
      );
    }
  } finally {
    await ctx.close();
  }
  const dado = await puntoDeToken({
    grant_type: "authorization_code",
    code: codigo ?? "",
    redirect_uri: vuelta(),
    client_id: CLIENTE,
    code_verifier: verificador,
  });
  const id = reclamaciones(String(dado["id_token"]));
  if (id["nonce"] !== nonce)
    throw new Error("el token de identidad no trae el nonce de la entrada");
  const iss = id["iss"];
  const sub = id["sub"];
  if (typeof iss !== "string" || typeof sub !== "string") throw new Error("sin iss o sin sub");
  let siguiente: string | undefined = String(dado["access_token"]);
  let renovacion = String(dado["refresh_token"]);
  let cola: Promise<unknown> = Promise.resolve();
  return {
    iss,
    sub,
    primero: reclamaciones(siguiente),
    acceso() {
      // De una en una: la renovación rota, y dos a la vez gastarían el mismo token de renovación.
      const turno = cola.then(async () => {
        if (siguiente !== undefined) {
          const t = siguiente;
          siguiente = undefined;
          return t;
        }
        const r = await puntoDeToken({
          grant_type: "refresh_token",
          refresh_token: renovacion,
          client_id: CLIENTE,
        });
        renovacion = String(r["refresh_token"]);
        return String(r["access_token"]);
      });
      cola = turno.catch(() => undefined);
      return turno;
    },
  };
}

/** Un token con la firma cambiada: con la forma de uno bueno, y que no valida. */
export function conOtraFirma(jwt: string): string {
  const [c, r, f = ""] = jwt.split(".");
  const firma = Buffer.from(f, "base64url");
  firma[0] = (firma[0] ?? 0) ^ 0xff;
  return [c, r, firma.toString("base64url")].join(".");
}

/** `mae-daemon` en el contenedor del demonio de las pruebas, con su configuración y sus datos. */
function maeDaemon(args: string[]): Promise<string> {
  const contenedor = process.env["MAE_WEB_CONTENEDOR_DEMONIO"];
  if (!contenedor || !/^[0-9a-f]{12,64}$/.test(contenedor)) {
    return Promise.reject(
      new Error("falta MAE_WEB_CONTENEDOR_DEMONIO (lo pone scripts/entorno.sh)"),
    );
  }
  // --data-dir, el del demonio (desarrollo/demonio/arrancar.sh): sin él, la CLI usaría otra tabla de
  // vinculaciones (la del directorio de omisión) y el demonio no vería nada.
  const orden = [
    "exec",
    contenedor,
    "mae-daemon",
    "--config",
    "/run/mae/daemon.toml",
    "--data-dir",
    "/datos/kb",
    ...args,
  ];
  return new Promise((bien, mal) => {
    execFile("docker", orden, { timeout: 30_000 }, (error, salida, avisos) => {
      if (error) mal(new Error(`mae-daemon ${args.slice(0, 2).join(" ")}: ${avisos.trim()}`));
      else bien(salida);
    });
  });
}

/** Las vinculaciones del demonio (`mae-daemon binding list`): issuer, subject, fingerprint, bound_by. */
export async function vinculaciones(): Promise<
  { issuer: string; subject: string; fingerprint: string; bound_by: string }[]
> {
  const lineas = (await maeDaemon(["binding", "list"])).trim().split("\n");
  if (lineas[0] !== "issuer\tsubject\tfingerprint\tkind\tbound_by\tbound_at") {
    throw new Error("binding list no empieza por su cabecera");
  }
  return lineas.slice(1).map((l) => {
    const [issuer = "", subject = "", fingerprint = "", , bound_by = ""] = l.split("\t");
    return { issuer, subject, fingerprint, bound_by };
  });
}

/** Quita la vinculación de `c` (si la hay) y comprueba, leyendo la tabla, que ya no está. */
export async function desvincular(c: { iss: string; sub: string }): Promise<void> {
  if ((await vinculaciones()).some((v) => v.issuer === c.iss && v.subject === c.sub)) {
    await maeDaemon(["binding", "unbind", "--issuer", c.iss, "--subject", c.sub]);
  }
  expect((await vinculaciones()).some((v) => v.issuer === c.iss && v.subject === c.sub)).toBe(
    false,
  );
}

/**
 * Vincula la cuenta `c` a la clave de `identidad` con la CLI del operador (`mae-daemon binding bind`,
 * sin prueba de posesión: bound_by admin), quitando antes lo que hubiera de la una o de la otra, y
 * comprueba, leyendo la tabla, que quedó así.
 */
export async function vincular(
  c: { iss: string; sub: string },
  identidad: Identidad,
): Promise<void> {
  const huella = huellaEditor(identidad);
  await desvincular(c);
  if ((await vinculaciones()).some((v) => v.fingerprint === huella)) {
    await maeDaemon(["binding", "unbind", "--fingerprint", huella]);
  }
  await maeDaemon([
    "binding",
    "bind",
    "--issuer",
    c.iss,
    "--subject",
    c.sub,
    "--fingerprint",
    huella,
  ]);
  const filas = (await vinculaciones()).filter((v) => v.issuer === c.iss && v.subject === c.sub);
  expect(filas.map((v) => [v.fingerprint, v.bound_by])).toEqual([[huella, "admin"]]);
}

/**
 * La cuenta del proveedor de `u` que ve el navegador (iss y sub), sin entrar: la prueba la necesita
 * para vincular antes de que la página entre. El sub de authentik (sub_mode hashed_user_id) es el uid
 * del usuario.
 */
export async function cuentaDe(u: Usuario): Promise<{ iss: string; sub: string }> {
  const r = await akShell(
    [
      "from authentik.core.models import User",
      `print('uid=' + User.objects.get(username='${u}', path='mae-web-pruebas').uid)`,
      "",
    ].join("\n"),
  );
  const m = /uid=([0-9a-f]{64})/.exec(r);
  if (!m?.[1]) throw new Error(`ak shell no dio el uid de ${u}`);
  return { iss: emisor(), sub: m[1] };
}
