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
import {
  expect,
  type Browser,
  type Frame,
  type Page,
  type Request,
  type Response,
} from "@playwright/test";
import {
  akShell,
  CLIENTE,
  codigoYPasoNuevos,
  emisor,
  pasoTotp,
  puertoAuthentik,
  secretosDe,
  type Usuario,
} from "../../../desarrollo/authentik.ts";
import { causaDelFallo } from "../../../desarrollo/demonio-lector.ts";
import { huellaEditor, type Identidad } from "../../../desarrollo/entorno.ts";
import { origenVite } from "../../../desarrollo/ws.ts";
import { CodeWait, type Verdict } from "./espera-codigo.ts";
import { ALCANCES } from "../../../src/editor/oidc.ts";

export const AUTHENTIK = `http://localhost:${String(puertoAuthentik())}`;

/** Un campo de authentik (los suyos, no las copias ocultas para los gestores de contraseñas). */
export const campo = (p: Page, nombre: string) =>
  p.locator(`input.pf-c-form-control[name="${nombre}"]`);

/** Va a entrar por el servidor de `origen`: /_/ sin sesión lleva derecho al proveedor (por /_/entrar). */
export async function irAEntrar(p: Page, origen: string): Promise<void> {
  await p.goto(`${origen}/_/`);
}

/** Rellena la entrada de authentik en `p` (la ventana): usuario, contraseña y, si `totp`, el código. */
export async function rellenarEntrada(p: Page, u: Usuario, totp: boolean): Promise<void> {
  const s = secretosDe(u);
  // Las peticiones del ejecutor del flujo, desde antes de la contraseña: la etapa del código manda su
  // propio reto (selected_challenge) en cuanto se pinta, y el código no sale hasta que ese POST acabe; y
  // si el código entró lo dice la etapa que se sirve después (espera-codigo.ts, incidencia #18).
  const espera = new CodeWait();
  const delEjecutor = (r: Request) => /\/api\/v3\/flows\/executor\//.test(r.url());
  const camposDe = new WeakMap<Request, string[]>();
  const alEmpezar = (r: Request) => {
    if (!delEjecutor(r) || r.method() !== "POST") return;
    let campos: string[] = [];
    try {
      const j: unknown = r.postDataJSON();
      if (typeof j === "object" && j !== null) campos = Object.keys(j);
    } catch {
      campos = [];
    }
    camposDe.set(r, campos);
    espera.postStarted(campos);
  };
  const alAcabar = (r: Request) => {
    const campos = camposDe.get(r);
    if (campos !== undefined) espera.postFinished(campos);
  };
  const alServir = (r: Response) => {
    if (!delEjecutor(r.request()) || r.request().method() !== "GET") return;
    void r
      .json()
      .then((j: Record<string, unknown>) => {
        if (typeof j["component"] === "string") espera.stageServed(j["component"]);
      })
      .catch(() => undefined);
  };
  // La página fuera del flujo de authentik (a la aplicación, o a su /if/user/): en Chromium, el cuerpo de la
  // etapa siguiente ya no se lee cuando la página se va (espera-codigo.ts).
  const alNavegar = (f: Frame) => {
    if (f === p.mainFrame() && !new URL(f.url()).pathname.startsWith("/if/flow/"))
      espera.pageLeftFlow();
  };
  if (totp) {
    p.on("framenavigated", alNavegar);
    p.on("request", alEmpezar);
    p.on("requestfinished", alAcabar);
    p.on("requestfailed", alAcabar);
    p.on("response", alServir);
  }
  try {
    await campo(p, "uidField").fill(u);
    await campo(p, "uidField").press("Enter");
    await campo(p, "password").fill(s.contrasena);
    await campo(p, "password").press("Enter");
    if (totp) await enviarCodigo(p, u, espera);
  } finally {
    p.off("framenavigated", alNavegar);
    p.off("request", alEmpezar);
    p.off("requestfinished", alAcabar);
    p.off("requestfailed", alAcabar);
    p.off("response", alServir);
  }
}

/** Una promesa que falla a los `ms` con `motivo`: solo corta un cuelgue, no decide nada (lo que se espera
 * es un evento del flujo). */
function plazo(ms: number, motivo: string): { promesa: Promise<never>; quitar: () => void } {
  let t: ReturnType<typeof setTimeout> | undefined;
  const promesa = new Promise<never>((_, rechazar) => {
    t = setTimeout(() => {
      rechazar(new Error(motivo));
    }, ms);
  });
  return {
    promesa,
    quitar: () => {
      clearTimeout(t);
    },
  };
}

/** La etapa del código: espera al reto de la página, manda el código y lee lo que contestó authentik. */
async function enviarCodigo(p: Page, u: Usuario, espera: CodeWait): Promise<void> {
  {
    const codigo = campo(p, "code");
    const g1 = plazo(30_000, "la etapa del código no pidió su reto (selected_challenge) en 30 s");
    try {
      await Promise.race([espera.readyForCode(), g1.promesa]);
    } finally {
      g1.quitar();
    }
    let { codigo: valor, paso: pasoDelCodigo } = await codigoYPasoNuevos(u);
    // Lo que contestó authentik al código (si llegó a mandarse): su etapa y sus errores, sin el resto
    // de la respuesta. Para saber, si se queda en la etapa del código, si se negó o no se mandó; y
    // cuántas veces se mandó (la petición, no la respuesta: una sin contestar también cuenta).
    const respuesta: { valor?: string } = {};
    const delFlujo = (r: Request) =>
      r.method() === "POST" && /\/api\/v3\/flows\/executor\//.test(r.url());
    // Solo las que llevan el código: la etapa manda otras sola (al pintarse, con un solo dispositivo,
    // elige su reto: contarlas hacía creer que el código ya había salido y no
    // se pulsaba). Lo que contestó authentik, también solo a esas.
    const conCodigo = (r: Request) => {
      if (!delFlujo(r)) return false;
      try {
        const j: unknown = r.postDataJSON();
        return typeof j === "object" && j !== null && Object.hasOwn(j, "code");
      } catch {
        return false;
      }
    };
    let mandados = 0;
    const alPedir = (r: Request) => {
      if (conCodigo(r)) mandados++;
    };
    const alResponder = (r: Response) => {
      if (!conCodigo(r.request())) return;
      void r
        .json()
        .then((j: Record<string, unknown>) => {
          respuesta.valor = JSON.stringify({
            estado: r.status(),
            component: j["component"],
            errores: j["response_errors"] ?? null,
          }).slice(0, 400);
        })
        .catch(() => {
          respuesta.valor = `estado ${String(r.status())}, sin JSON`;
        });
    };
    p.on("request", alPedir);
    p.on("response", alResponder);
    // Con el botón, no con Enter (que a veces no llega al formulario), con el código ya en el campo
    // (se compara, sin ponerlo en ningún mensaje). authentik puede mandarlo solo al llenarse el campo
    // (28/12: la entrada siguió y el campo ya no estaba): si ya salió una petición, no se pulsa, y que
    // el campo ya no esté no es un fallo.
    const mandar = async () => {
      const antes = mandados;
      await codigo.fill(valor);
      await expect
        .poll(
          async () =>
            mandados > antes ||
            (await codigo.inputValue({ timeout: 1_000 }).catch(() => "")) === valor,
          { timeout: 5_000 },
        )
        .toBe(true);
      if (mandados === antes)
        // Si el formulario se manda solo a la vez que el clic, el botón se va: no es un fallo (lo dice
        // después mandados).
        await p
          .getByRole("button", { name: "Continue" })
          .click({ timeout: 10_000 })
          .catch(() => undefined);
      return pasoTotp();
    };
    let pasoAlMandar: number | undefined;
    let reenvio = "";
    try {
      pasoAlMandar = await mandar();
      // Un clic que no mandó nada (28/12, Firefox: la etapa del código siguió sin ninguna petición):
      // otra vez, una sola, y dicho. Un código que no se mandó no se gastó: el mismo si sigue su paso.
      // Uno que se mandó nunca se manda otra vez (authentik no acepta un paso dos veces).
      try {
        await expect.poll(() => mandados, { timeout: 10_000 }).toBeGreaterThan(0);
      } catch {
        const largo = (await codigo.inputValue().catch(() => "")).length;
        const valido = await codigo
          .evaluate((e) => (e as HTMLInputElement).checkValidity())
          .catch(() => "?");
        reenvio = `el primer clic no mandó el código (el campo, con ${String(largo)} caracteres, válido: ${String(valido)}), y se mandó otra vez; `;
        console.warn(`rellenarEntrada (${u}): ${reenvio}`);
        if (pasoTotp() !== pasoDelCodigo)
          ({ codigo: valor, paso: pasoDelCodigo } = await codigoYPasoNuevos(u));
        pasoAlMandar = await mandar();
      }
      // Lo que contestó authentik lo dice lo que pasa después del código: otra etapa, o la página fuera del
      // flujo, entró; la etapa del código otra vez, no entró, y se dice en seguida. El plazo de abajo (36 s
      // tardó el servidor lento del 29/12) solo corta un cuelgue, por debajo del tope de la prueba. Si no entró, se dice en qué etapa del flujo se quedó (etapaDelFlujo), qué contestó al
      // código, cuántas veces se mandó y en qué paso TOTP se hizo y se mandó (sin el código).
      const g2 = plazo(
        60_000,
        "tras el código, ni otra etapa ni la página fuera del flujo en 60 s",
      );
      let veredicto: Verdict;
      try {
        veredicto = await Promise.race([espera.verdict(), g2.promesa]);
      } finally {
        g2.quitar();
      }
      if (veredicto === "repeated")
        throw new Error("authentik volvió a servir la etapa del código");
    } catch (e) {
      // Con lo que falló de verdad (su primera línea): que no se diga «se quedó» de otra cosa.
      const causa = (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "";
      throw new Error(
        `la entrada de ${u} se quedó en la etapa del código: ${await etapaDelFlujo(p)}; ${reenvio}` +
          `al código, authentik contestó: ${respuesta.valor ?? `nada (peticiones mandadas: ${String(mandados)})`}; ` +
          `paso del código ${String(pasoDelCodigo)}, al mandarlo ${String(pasoAlMandar)}; ` +
          `falló: ${causa.slice(0, 200)}; en ${new URL(p.url()).pathname}`,
        { cause: e },
      );
    } finally {
      p.off("request", alPedir);
      p.off("response", alResponder);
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
      if (error)
        mal(
          new Error(
            `mae-daemon ${args.slice(0, 2).join(" ")}: ${causaDelFallo(error, avisos, 30_000)}`,
          ),
        );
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

/** Si `huella` está entre las claves revocadas del demonio (`binding revoked`, con su cabecera). */
export async function revocada(huella: string): Promise<boolean> {
  const lineas = (await maeDaemon(["binding", "revoked"])).trim().split("\n");
  if (lineas[0] !== "fingerprint\tissuer\tsubject\trevoked_at") {
    throw new Error("binding revoked no empieza por su cabecera");
  }
  return lineas.slice(1).some((l) => l.split("\t")[0] === huella);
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
  // Desde MAE v0.14.309 (ADR-098, enmienda 5), desvincular una clave la revoca: no se vincula otra
  // vez (409 key_revoked) hasta que la CLI la «unrevoke». Aquí la misma clave vuelve a la cuenta.
  if (await revocada(huella)) await maeDaemon(["binding", "unrevoke", "--fingerprint", huella]);
  expect(await revocada(huella)).toBe(false);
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
