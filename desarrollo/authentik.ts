// SPDX-License-Identifier: GPL-3.0-or-later
// El authentik de desarrollo (ADR-0005; desarrollo/compose.authentik.yml, scripts/entorno.sh
// authentik): los secretos, la configuración (el blueprint desarrollo/authentik/mae-web.yaml) y los
// usuarios de prueba, y lo que las pruebas necesitan de ellos (los códigos TOTP).
//
//   node desarrollo/authentik.ts preparar      # secretos de authentik y de los usuarios, los que falten
//   node desarrollo/authentik.ts configurar    # aplica el blueprint y pone contraseñas y TOTP
//
// Los secretos, en .cache/authentik/ (0700), nunca en el repositorio, nunca en la terminal, nunca en
// argumentos ni en el entorno de un proceso:
// - secretos/secret_key y secretos/pg_password: los de authentik y su base. Se dan a quien corre
//   authentik dentro del contenedor (uid 1000) con un chown en un contenedor de usar y tirar, 0400, y
//   el compose los monta fichero a fichero. Después, este usuario ya no los lee (no le hace falta).
// - usuarios.json (0600): la contraseña y la semilla TOTP de cada usuario de prueba (usuario1, en
//   grupo-prueba-editores y en grupo-prueba-demonio; usuario2, en ninguno; usuario3, solo en
//   grupo-prueba-editores). Llegan a authentik por la entrada estándar de `ak shell` en el
//   trabajador; las pruebas los leen de aquí para entrar. Un usuario nuevo en la lista se añade al fichero sin tocar los que ya estaban.
//
// Y la parte de la configuración del demonio que lo une a este authentik (`configuracionDemonio`, que
// scripts/entorno.sh pone al final de la de la imagen con MAE_WEB_OIDC=1).
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { RAIZ } from "./entorno.ts";

export const DIR_AUTHENTIK =
  process.env["MAE_WEB_DIR_AUTHENTIK"] ?? join(RAIZ, ".cache", "authentik");
const DIR_SECRETOS = join(DIR_AUTHENTIK, "secretos");
const FICHERO_USUARIOS = join(DIR_AUTHENTIK, "usuarios.json");

/** La imagen de authentik (la del compose: desarrollo/compose.authentik.yml). */
export const IMAGEN_AUTHENTIK =
  "ghcr.io/goauthentik/server:2026.8.5@sha256:602227a86455d6772e3d16b7d852713c4f864f40df5df894abd1285bb53979a5";

/**
 * Los usuarios de prueba (desarrollo/authentik/mae-web.yaml): usuario1 pasa las dos puertas (la de authentik
 * y la del demonio); usuario2, ninguna; usuario3, la de authentik y no la del demonio (la prueba de
 * group_required).
 */
export const USUARIOS = ["usuario1", "usuario2", "usuario3"] as const;
export type Usuario = (typeof USUARIOS)[number];

/** El slug de la aplicación y el client_id del blueprint. */
export const APLICACION = "mae-web";
export const CLIENTE = "mae-web-desarrollo";
/** La audiencia que el blueprint añade a «aud»: el canonical_resource_uri del demonio del entorno. */
export const AUDIENCIA_DEMONIO = "https://127.0.0.1:9475";
/**
 * El grupo que deja autorizar la aplicación en authentik (su política): la puerta de authentik.
 */
export const GRUPO_APLICACION = "grupo-prueba-editores";
/**
 * El grupo del demonio: el de oauth.allowed_groups del demonio (ADR-098 D4), la puerta del demonio.
 * Otro que el de la aplicación, para que la del demonio se pueda probar sola (usuario3 pasa la de
 * authentik y no esta).
 */
export const GRUPO_DEMONIO = "grupo-prueba-demonio";

/**
 * Lo que dura como mucho una sesión de /ws con un token del proveedor (oauth.ws_max_idp_session_secs,
 * ADR-099 enmienda 2 de MAE), según el demonio: el de desarrollo, 900 s (lo de omisión de MAE y lo del
 * despliegue de ejemplo); el de las pruebas, 75 s, por encima de los 60 s del aviso para renovar
 * (ws_renew_lead_secs, desarrollo/demonio/daemon.toml: con menos, MAE deja /ws apagado) y por
 * debajo de los 5 min del token de acceso (access_token_validity del blueprint): así el plazo de la
 * sesión es el del tope, no el del token, y las pruebas ven el tope y su renovación en un minuto y
 * pico, no en quince.
 */
export const TOPE_SESION_S = { arrancar: 900, pruebas: 75 } as const;
export type ModoDemonio = keyof typeof TOPE_SESION_S;

/**
 * Las líneas que se añaden a la sección [oauth] de la configuración del demonio (la última de
 * desarrollo/demonio/daemon.toml) para que admita los tokens de este authentik. Solo para el entorno de
 * desarrollo y sus pruebas (MAE_WEB_OIDC=1): no hay otra configuración del demonio en este
 * repositorio. Cada clave, con su porqué.
 */
export function configuracionDemonio(puerto: number, modo: ModoDemonio): string {
  if (!Number.isInteger(puerto) || puerto < 1 || puerto > 65535) {
    throw new Error(`no es un puerto: ${String(puerto)}`);
  }
  return [
    "",
    "# Con MAE_WEB_OIDC=1 (scripts/entorno.sh, desarrollo/authentik.ts): los tokens del authentik de",
    "# desarrollo. Solo en local; no hay otra configuración del demonio en este repositorio.",
    "# El JWKS, del servidor de authentik por su red (desarrollo/compose.oidc.yml), sin TLS.",
    'jwks_url = "http://servidor:9000/application/o/mae-web/jwks/"',
    "# El cliente del JWKS necesita alguna CA aunque vaya por http (sin ninguna, MAE deja el escucha",
    "# apagado), y la imagen no tiene: la única, el certificado del propio escucha, que no firma nada más",
    "# (desarrollo/tls-ws.ts). En vez de las del sistema (MAE 0.14.157).",
    'jwks_ca_file = "/tls/ws.crt"',
    "# El emisor que ve el navegador (authentik lo forma con el Host): el «iss» que se comprueba, y la",
    "# mitad de la clave de la tabla de vinculaciones (iss, sub).",
    `issuer = "${emisor(puerto)}"`,
    "# La puerta de grupo del demonio (ADR-098 D4): solo un token con el grupo del demonio, en la",
    "# reclamación «groups» (la del alcance profile de authentik). Se mira en cada petición, antes que la",
    "# vinculación (403 group_required).",
    'groups_claim = "groups"',
    "# El grupo del demonio (GRUPO_DEMONIO): otro que el de la aplicación en authentik.",
    `allowed_groups = ["${GRUPO_DEMONIO}"]`,
    "# Vincular la cuenta a una clave con prueba de posesión (POST /identity/challenge e /identity/bind):",
    "# la página de la clave del despliegue de ejemplo. La CLI del operador (`mae-daemon binding`) vale sin esto.",
    "identity_binding_enabled = true",
    "# /ws y /ws/ticket admiten un token del proveedor vinculado a una clave (ADR-099 enmienda 2 de",
    "# MAE): el principal es la huella vinculada; sin vincular, 403 identity_not_bound. Para el despliegue de ejemplo.",
    "ws_accept_bound_idp = true",
    "# Lo más que dura una sesión así sin renovar (con session/renew y un token nuevo): cada renovación",
    "# vuelve a leer la vinculación y el grupo. Ver TOPE_SESION_S en desarrollo/authentik.ts.",
    `ws_max_idp_session_secs = ${String(TOPE_SESION_S[modo])}`,
    "",
  ].join("\n");
}

export function puertoAuthentik(): number {
  return Number(process.env["MAE_WEB_PUERTO_AUTHENTIK"] ?? "9476");
}

/**
 * El emisor (iss) de los tokens: authentik lo forma con el Host de cada petición, así que es el de la
 * dirección por la que el navegador habla con él. Siempre localhost: así su cookie de sesión no es la
 * del origen de Vite (127.0.0.1), que es otro sitio para el navegador.
 */
export function emisor(puerto = puertoAuthentik()): string {
  return `http://localhost:${String(puerto)}/application/o/${APLICACION}/`;
}

interface SecretosUsuario {
  contrasena: string;
  /** La semilla TOTP, en hexadecimal (la forma de authentik: TOTPDevice.key). 20 bytes. */
  totp: string;
}

/** Escribe `texto` en un fichero nuevo con `modo`, de golpe (rename): nunca a medias, nunca abierto. */
function escribirSecreto(ruta: string, texto: string, modo: number): void {
  const nuevo = `${ruta}.nuevo`;
  const fd = openSync(nuevo, "wx", modo);
  try {
    writeSync(fd, texto);
  } finally {
    closeSync(fd);
  }
  chmodSync(nuevo, modo);
  renameSync(nuevo, ruta);
}

function docker(args: string[], entrada?: string): Promise<string> {
  return new Promise((bien, mal) => {
    const p = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    let salida = "";
    let avisos = "";
    p.stdout.on("data", (t: Buffer) => (salida += t.toString()));
    p.stderr.on("data", (t: Buffer) => (avisos += t.toString()));
    p.on("error", mal);
    p.on("close", (codigo) => {
      if (codigo === 0) bien(salida);
      // Lo que se escribió no lleva secretos: el guion de `ak shell` no escribe ninguno.
      else
        mal(
          new Error(
            `docker ${args[0] ?? ""} salió con ${String(codigo)}: ${avisos.trim().slice(-2000)}`,
          ),
        );
    });
    p.stdin.end(entrada ?? "");
  });
}

/**
 * Los secretos que falten. Los de authentik, para el uid 1000 del contenedor (0400); los de los
 * usuarios, para este usuario (0600). El directorio, 0700 aunque ya existiera.
 */
export async function preparar(): Promise<string[]> {
  const nuevos: string[] = [];
  mkdirSync(DIR_SECRETOS, { recursive: true, mode: 0o700 });
  chmodSync(DIR_AUTHENTIK, 0o700);
  chmodSync(DIR_SECRETOS, 0o700);
  const deAuthentik: string[] = [];
  for (const [nombre, bytes] of [
    ["secret_key", 48],
    ["pg_password", 32],
  ] as const) {
    const ruta = join(DIR_SECRETOS, nombre);
    if (existsSync(ruta)) continue;
    escribirSecreto(ruta, randomBytes(bytes).toString("base64url"), 0o600);
    deAuthentik.push(nombre);
    nuevos.push(nombre);
  }
  if (deAuthentik.length > 0) {
    // Para el usuario de authentik (uid 1000 dentro del contenedor; con Docker sin privilegios, otro
    // uid fuera), y solo de lectura.
    await docker([
      "run",
      "--rm",
      "--network",
      "none",
      "--user",
      "0",
      "--entrypoint",
      "sh",
      "-v",
      `${DIR_SECRETOS}:/s`,
      IMAGEN_AUTHENTIK,
      "-c",
      'cd /s && chown 1000:1000 "$@" && chmod 0400 "$@"',
      "sh",
      ...deAuthentik,
    ]);
  }
  const antes = existsSync(FICHERO_USUARIOS)
    ? (JSON.parse(readFileSync(FICHERO_USUARIOS, "utf8")) as Record<string, SecretosUsuario>)
    : undefined;
  const usuarios = anadirUsuarios(antes ?? {}, () => ({
    contrasena: randomBytes(24).toString("base64url"),
    totp: randomBytes(20).toString("hex"),
  }));
  if (usuarios.anadidos.length > 0) {
    // Fichero nuevo (escribirSecreto no pisa uno a medias), y después en su sitio.
    rmSync(`${FICHERO_USUARIOS}.nuevo`, { force: true });
    escribirSecreto(FICHERO_USUARIOS, `${JSON.stringify(usuarios.todos)}\n`, 0o600);
    nuevos.push(
      antes === undefined ? "usuarios.json" : `usuarios.json (${usuarios.anadidos.join(", ")})`,
    );
  }
  // Cerrado aunque ya existiera abierto.
  chmodSync(FICHERO_USUARIOS, 0o600);
  return nuevos;
}

/**
 * Los usuarios de `antes` y, de USUARIOS, los que falten, con secretos de `nuevo`. Los que ya estaban
 * no se tocan: su contraseña y su TOTP siguen valiendo en authentik.
 */
export function anadirUsuarios(
  antes: Record<string, SecretosUsuario>,
  nuevo: () => SecretosUsuario,
): { todos: Record<string, SecretosUsuario>; anadidos: string[] } {
  const todos = { ...antes };
  const anadidos: string[] = [];
  for (const u of USUARIOS) {
    if (Object.hasOwn(todos, u)) continue;
    todos[u] = nuevo();
    anadidos.push(u);
  }
  return { todos, anadidos };
}

/** La contraseña y la semilla de un usuario de prueba (de .cache/authentik/usuarios.json). */
export function secretosDe(u: Usuario): SecretosUsuario {
  const todos = JSON.parse(readFileSync(FICHERO_USUARIOS, "utf8")) as Record<string, unknown>;
  const s = todos[u] as Partial<SecretosUsuario> | undefined;
  if (
    typeof s?.contrasena !== "string" ||
    typeof s.totp !== "string" ||
    !/^[0-9a-f]{40}$/.test(s.totp)
  ) {
    throw new Error(`usuarios.json no tiene bien a ${u}`);
  }
  return { contrasena: s.contrasena, totp: s.totp };
}

/** El código TOTP (RFC 6238: SHA-1, 6 cifras, pasos de 30 s) de la semilla `hex` en el paso `paso`. */
export function codigoTotp(hex: string, paso: number): string {
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(paso));
  const h = createHmac("sha1", Buffer.from(hex, "hex")).update(contador).digest();
  const desplazamiento = (h[h.length - 1] ?? 0) & 0x0f;
  const n = h.readUInt32BE(desplazamiento) & 0x7fffffff;
  return String(n % 1_000_000).padStart(6, "0");
}

/** El paso TOTP de ahora. */
export function pasoTotp(ahoraMs = Date.now()): number {
  return Math.floor(ahoraMs / 30_000);
}

/**
 * Un código que authentik aceptará para `u`: authentik no acepta dos veces el mismo paso ni uno
 * anterior al último usado (TOTPDevice.last_t), y sí uno del paso siguiente (tolerancia 1). El último
 * paso usado de cada usuario se apunta en .cache/authentik (con un cerrojo en el fichero: varias
 * pruebas a la vez); si hace falta, se espera al paso siguiente.
 */
export async function codigoNuevo(u: Usuario): Promise<string> {
  const ruta = join(DIR_AUTHENTIK, `ultimo-paso-${u}`);
  const cerrojo = `${ruta}.cerrojo`;
  for (let i = 0; ; i++) {
    try {
      closeSync(openSync(cerrojo, "wx", 0o600));
      break;
    } catch {
      if (i > 600) throw new Error(`el cerrojo de los códigos de ${u} no se suelta (${cerrojo})`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    const ultimo = existsSync(ruta) ? Number(readFileSync(ruta, "utf8")) || 0 : 0;
    let paso = Math.max(pasoTotp(), ultimo + 1);
    // Más allá del paso siguiente no se acepta: se espera.
    while (paso > pasoTotp() + 1) await new Promise((r) => setTimeout(r, 500));
    paso = Math.max(paso, pasoTotp());
    writeFileSync(ruta, String(paso));
    return codigoTotp(secretosDe(u).totp, paso);
  } finally {
    // Sin el cerrojo, aunque falle.
    rmSync(cerrojo, { force: true });
  }
}

/** El guion de `ak shell` que pone contraseñas y TOTP: llega por la entrada estándar, con los datos. */
export function guionUsuarios(datos: Record<string, SecretosUsuario>): string {
  // Los datos van en JSON dentro de un literal de Python: base64url y hexadecimal, sin comillas que
  // escapar (se comprueba).
  const json = JSON.stringify(datos);
  if (!/^[A-Za-z0-9_\-{}":,]*$/.test(json)) throw new Error("los secretos tienen otros caracteres");
  return [
    "import json",
    "from authentik.core.models import User",
    "from authentik.stages.authenticator_totp.models import TOTPDevice",
    `datos = json.loads('${json}')`,
    "for nombre, d in datos.items():",
    "    u = User.objects.get(username=nombre, path='mae-web-pruebas')",
    "    u.set_password(d['contrasena'])",
    "    u.save()",
    "    TOTPDevice.objects.filter(user=u).delete()",
    "    TOTPDevice.objects.create(user=u, name='mae-web-pruebas', key=d['totp'], confirmed=True)",
    // akadmin, sin contraseña, deja abierta la configuración inicial de authentik (/if/flow/initial-
    // setup/): cualquiera que llegue al puerto se haría administrador. Una al azar, que nadie sabe ni
    // se guarda, la cierra.
    "import secrets",
    "a = User.objects.filter(username='akadmin').first()",
    "if a is not None and not a.has_usable_password():",
    "    a.set_password(secrets.token_urlsafe(32))",
    "    a.save()",
    // Y la configuración inicial, dada por hecha: la raíz va a la interfaz de usuario.
    "from authentik.core.apps import Setup",
    "Setup.set(True)",
    "print('usuarios: ' + ', '.join(sorted(datos)))",
    "",
  ].join("\n");
}

/** El contenedor de un servicio del proyecto de authentik (lo pone scripts/entorno.sh). */
function contenedor(variable: "MAE_WEB_CONTENEDOR_TRABAJADOR"): string {
  const c = process.env[variable];
  if (!c || !/^[0-9a-f]{12,64}$/.test(c))
    throw new Error(`falta ${variable} (lo pone scripts/entorno.sh)`);
  return c;
}

/** Aplica el blueprint y pone las contraseñas y los TOTP de los usuarios de prueba. */
export async function configurar(): Promise<void> {
  const trabajador = contenedor("MAE_WEB_CONTENEDOR_TRABAJADOR");
  const puertoVite = process.env["MAE_WEB_PUERTO"] ?? "5179";
  if (!/^[1-9][0-9]{0,4}$/.test(puertoVite))
    throw new Error(`MAE_WEB_PUERTO no es un puerto: ${puertoVite}`);
  // `ak apply_blueprint` sale con 0 aunque el blueprint no se aplique: se mira lo que dice.
  const salida = await docker([
    "exec",
    "-e",
    `MAE_WEB_PUERTO=${puertoVite}`,
    trabajador,
    "ak",
    "apply_blueprint",
    "mae-web/mae-web.yaml",
  ]);
  if (/error|failed|warning/i.test(salida)) {
    throw new Error(`el blueprint no se aplicó:\n${salida.slice(-3000)}`);
  }
  const datos: Record<string, SecretosUsuario> = {};
  for (const u of USUARIOS) datos[u] = secretosDe(u);
  // El guion (con los secretos) por la entrada estándar; en los argumentos, solo cómo leerlo.
  const r = await docker(
    ["exec", "-i", trabajador, "ak", "shell", "-c", "import sys; exec(sys.stdin.read())"],
    guionUsuarios(datos),
  );
  if (!r.includes(`usuarios: ${[...USUARIOS].sort().join(", ")}`)) {
    throw new Error("ak shell no dijo que pusiera los usuarios");
  }
}

/** Espera a que authentik esté listo (su comprobación de salud), antes de configurarlo. */
export async function esperarArranque(plazoMs = 300_000): Promise<void> {
  const fin = Date.now() + plazoMs;
  while (Date.now() < fin) {
    try {
      const r = await fetch(`http://127.0.0.1:${String(puertoAuthentik())}/-/health/ready/`);
      if (r.status === 200 || r.status === 204) return;
    } catch {
      // todavía no escucha
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("authentik no estuvo listo (/-/health/ready/)");
}

/** Espera a que authentik sirva el descubrimiento OIDC de la aplicación, y un JWKS con una clave RSA. */
export async function esperar(plazoMs = 300_000): Promise<void> {
  const fin = Date.now() + plazoMs;
  const base = `http://127.0.0.1:${String(puertoAuthentik())}/application/o/${APLICACION}`;
  let ultimo = "";
  while (Date.now() < fin) {
    try {
      const d = await fetch(`${base}/.well-known/openid-configuration`);
      if (d.status === 200) {
        const j = (await fetch(`${base}/jwks/`).then((r) => r.json())) as {
          keys?: { kty?: string; kid?: string; n?: string; e?: string }[];
        };
        const claves = j.keys ?? [];
        if (claves.length > 0 && claves.every((k) => k.kty === "RSA" && k.kid && k.n && k.e))
          return;
        ultimo = `el JWKS no tiene solo claves RSA (${JSON.stringify(claves.map((k) => k.kty))})`;
      } else ultimo = `descubrimiento: ${String(d.status)}`;
    } catch (e) {
      ultimo = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`authentik no estuvo listo: ${ultimo}`);
}

/** Corre `ak shell` en el trabajador con `guion` por la entrada estándar (las pruebas). */
export function akShell(guion: string): Promise<string> {
  return docker(
    [
      "exec",
      "-i",
      contenedor("MAE_WEB_CONTENEDOR_TRABAJADOR"),
      "ak",
      "shell",
      "-c",
      "import sys; exec(sys.stdin.read())",
    ],
    guion,
  );
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const [orden] = process.argv.slice(2);
  try {
    if (orden === "preparar") {
      const nuevos = await preparar();
      if (nuevos.length > 0) console.log(`authentik: secretos nuevos: ${nuevos.join(", ")}`);
    } else if (orden === "configurar") {
      await esperarArranque();
      await configurar();
      await esperar();
      console.log("authentik: configurado");
    } else if (orden === "esperar") {
      await esperar();
    } else if (orden === "demonio") {
      // Lo que scripts/entorno.sh añade a la configuración del demonio (sin secretos).
      const [puerto, modo] = process.argv.slice(3);
      if (modo !== "arrancar" && modo !== "pruebas") throw new Error("modo: arrancar | pruebas");
      if (!/^[1-9][0-9]{0,4}$/.test(puerto ?? ""))
        throw new Error(`no es un puerto: ${String(puerto)}`);
      process.stdout.write(configuracionDemonio(Number(puerto), modo));
    } else {
      console.error(
        "uso: node desarrollo/authentik.ts preparar | configurar | esperar | demonio PUERTO arrancar|pruebas",
      );
      process.exitCode = 2;
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
