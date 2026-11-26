// SPDX-License-Identifier: GPL-3.0-or-later
// Lo común de las pruebas OIDC contra el authentik de desarrollo (npm run test:navegador:oidc): rellenar
// la entrada de authentik (oidc-editor.spec.ts y oidc-lector.spec.ts, por el servidor), entrar desde
// la prueba (el código de autorización con PKCE S256 del cliente público, para tener el token en Node:
// el contrato del demonio, oidc-vinculada.spec.ts), renovar, y la tabla de vinculaciones del demonio
// (`mae-daemon binding`, la CLI del operador).
//
// Los tokens y las contraseñas no salen de aquí: ni a la terminal, ni a un registro, ni a los
// argumentos de un proceso, ni al mensaje de una aserción que falla (se compara lo que se deriva de
// ellos, nunca el token).
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { expect, type Browser, type Page } from "@playwright/test";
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

/** Un campo de authentik (los suyos, no las copias ocultas para los gestores de contraseñas). */
export const campo = (p: Page, nombre: string) =>
  p.locator(`input.pf-c-form-control[name="${nombre}"]`);

/**
 * Va a entrar por el servidor de `origen`: su página de entrar (/_/ sin sesión), y su botón, que lleva
 * al proveedor (por /_/entrar).
 */
export async function irAEntrar(p: Page, origen: string): Promise<void> {
  await p.goto(`${origen}/_/`);
  await p.getByRole("link", { name: "Entrar con tu cuenta de producción" }).click();
}

/** Rellena la entrada de authentik en `p` (la ventana): usuario, contraseña y, si `totp`, el código. */
export async function rellenarEntrada(p: Page, u: Usuario, totp: boolean): Promise<void> {
  const s = secretosDe(u);
  await campo(p, "uidField").fill(u);
  await campo(p, "uidField").press("Enter");
  await campo(p, "password").fill(s.contrasena);
  await campo(p, "password").press("Enter");
  if (totp) {
    const codigo = campo(p, "code");
    await codigo.fill(await codigoNuevo(u));
    // Con el botón, no con Enter (que a veces no llega al formulario), y hasta que la etapa del código
    // ya no está: si sigue, se dice en qué etapa del flujo se quedó (etapaDelFlujo).
    await p.getByRole("button", { name: "Continue" }).click();
    try {
      await codigo.waitFor({ state: "detached", timeout: 30_000 });
    } catch {
      throw new Error(
        `la entrada de ${u} se quedó en la etapa del código: ${await etapaDelFlujo(p)}`,
      );
    }
  }
}

/** En qué etapa del flujo de authentik está `p` y sus errores (su ejecutor: GET no avanza el flujo). */
export async function etapaDelFlujo(p: Page): Promise<string> {
  return p
    .evaluate(async () => {
      const slug = location.pathname.split("/").filter(Boolean).pop() ?? "";
      const r = await fetch(`/api/v3/flows/executor/${slug}/${location.search}`, {
        headers: { Accept: "application/json" },
      });
      const j = (await r.json()) as Record<string, unknown>;
      return JSON.stringify({
        estado: r.status,
        component: j["component"],
        errores: j["response_errors"] ?? null,
      }).slice(0, 400);
    })
    .catch(() => "?");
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

/**
 * La vuelta registrada para el cliente público en el blueprint (desarrollo/authentik/mae-web.yaml).
 * La página ya no existe (el editor entra por el servidor): la prueba lee el código de la petición.
 */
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
    // primera petición): se lee de los eventos de petición (la página de la vuelta no hace falta).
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
      // El flujo de authentik se pinta en un shadow DOM: el texto de la página no dice en qué etapa
      // se quedó. Su ejecutor lo dice (GET no avanza el flujo): la etapa y sus errores, sin valores.
      const etapa = await etapaDelFlujo(p);
      throw new Error(
        `la entrada de ${u} no volvió con el código (se quedó en ${new URL(p.url()).pathname}: ${dice}; etapa: ${etapa})`,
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
