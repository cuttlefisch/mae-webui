// SPDX-License-Identifier: GPL-3.0-or-later
// El authentik de desarrollo (ADR-0005; desarrollo/compose.authentik.yml, scripts/entorno.sh
// authentik): los secretos, la configuración (el blueprint desarrollo/authentik/mae-web.yaml) y los
// usuarios de prueba, y lo que las pruebas necesitan de ellos (los códigos TOTP).
//
//   node desarrollo/authentik.ts preparar      # secretos de authentik y de los usuarios, los que falten
//   node desarrollo/authentik.ts configurar    # espera al arranque de authentik, aplica el blueprint
//                                              # y pone contraseñas y TOTP
//
// Los secretos, en .cache/authentik/ (0700), nunca en el repositorio, nunca en la terminal, nunca en
// argumentos ni en el entorno de un proceso:
// - secretos/secret_key y secretos/pg_password: los de authentik y su base. Se dan a quien corre
//   authentik dentro del contenedor (uid 1000) con un chown en un contenedor de usar y tirar, 0400, y
//   el compose los monta fichero a fichero. Después, este usuario ya no los lee (no le hace falta).
// - usuarios.json (0600): la contraseña y la semilla TOTP de cada usuario de prueba (usuario1, en
//   grupo-prueba-editores y en grupo-prueba-demonio; usuario2, en ninguno; usuario3, solo en
//   grupo-prueba-editores; dora, como usuario1 y en grupo-prueba-aprobadores; eva, como usuario1). Llegan a authentik por la entrada estándar de `ak shell` en el
//   trabajador; las pruebas los leen de aquí para entrar. Un usuario nuevo en la lista se añade al fichero sin tocar los que ya estaban.
// - secretos/cliente-lector (0600, de este usuario): el secreto del cliente confidencial del lector
//   (CLIENTE_LECTOR; desarrollo/bff.ts). Llega a authentik igual, por la entrada estándar de `ak shell`.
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
 * group_required); dora, las dos, como usuario1: otra persona, la que aprueba lo que usuario1 pide en la revisión
 * (pruebas/navegador/entorno/oidc-revision.spec.ts), la única de GRUPO_APROBADORES; eva, como usuario1: una
 * tercera persona, la que revisa (pruebas/navegador/entorno/oidc-revision-practica.spec.ts).
 */
export const USUARIOS = ["usuario1", "usuario2", "usuario3", "dora", "eva"] as const;
export type Usuario = (typeof USUARIOS)[number];

/** El slug de la aplicación y el client_id del blueprint. */
export const APLICACION = "mae-web";
export const CLIENTE = "mae-web-desarrollo";
/** La audiencia que el blueprint añade a «aud»: el canonical_resource_uri del demonio del entorno. */
export const AUDIENCIA_DEMONIO = "https://127.0.0.1:9475";
/**
 * El lector (ADR-0005, enmienda del 2026-11-21): otra aplicación, con un cliente confidencial, su
 * emisor y su vuelta (desarrollo/authentik/mae-web.yaml). Habla con un demonio propio (desarrollo/bff.ts).
 */
export const APLICACION_LECTOR = "mae-web-lector";
export const CLIENTE_LECTOR = "mae-web-lector-desarrollo";

/** Un puerto de una variable, o el de omisión; si la variable no es un puerto, un error. */
function puertoDe(variable: string, omision: number): number {
  const v = process.env[variable];
  if (v === undefined) return omision;
  if (!/^[1-9][0-9]{0,4}$/.test(v) || Number(v) > 65535)
    throw new Error(`${variable} no es un puerto: ${v}`);
  return Number(v);
}
/** El puerto del servidor del lector: su origen es https://127.0.0.1:<este>. */
export const puertoLector = () => puertoDe("MAE_WEB_PUERTO_LECTOR", 9477);
/** El del demonio del lector: su canonical_resource_uri es https://127.0.0.1:<este>. */
export const puertoDemonioLector = () => puertoDe("MAE_WEB_PUERTO_DEMONIO_LECTOR", 9478);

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
 * El grupo de quienes aprueban en la revisión de punta a punta, con dora sola: una KB del demonio es de
 * una organización y su política nombra solo grupos del directorio (ADR-113 enmienda 6 de MAE,
 * group_performer_required); el demonio lee el grupo de la reclamación «groups» de cada petición.
 */
export const GRUPO_APROBADORES = "grupo-prueba-aprobadores";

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
export function emisor(puerto = puertoAuthentik(), aplicacion = APLICACION): string {
  return `http://localhost:${String(puerto)}/application/o/${aplicacion}/`;
}

const FICHERO_CLIENTE_LECTOR = join(DIR_SECRETOS, "cliente-lector");

/** El secreto del cliente del lector (de .cache/authentik/secretos/cliente-lector). */
export function secretoLector(): string {
  const s = readFileSync(FICHERO_CLIENTE_LECTOR, "utf8").trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(s))
    throw new Error("secretos/cliente-lector no tiene bien el secreto");
  return s;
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
  if (!existsSync(FICHERO_CLIENTE_LECTOR)) {
    // De este usuario (lo lee desarrollo/bff.ts), no del de authentik: a authentik llega por ak shell.
    // Sin el .nuevo de un arranque que murió a medias (escribirSecreto no pisa uno).
    rmSync(`${FICHERO_CLIENTE_LECTOR}.nuevo`, { force: true });
    escribirSecreto(FICHERO_CLIENTE_LECTOR, randomBytes(32).toString("base64url"), 0o600);
    nuevos.push("cliente-lector");
  }
  chmodSync(FICHERO_CLIENTE_LECTOR, 0o600);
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
 * anterior al último usado (TOTPDevice.last_t). Siempre el del paso de ahora: si ya se usó, se espera
 * al siguiente (hasta 30 s). El último paso usado de cada usuario se apunta en .cache/authentik (con
 * un cerrojo en el fichero: varias pruebas a la vez).
 * Con su paso TOTP, para decir, si authentik no lo acepta, en qué paso se hizo.
 */
export async function codigoYPasoNuevos(u: Usuario): Promise<{ codigo: string; paso: number }> {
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
    // El código del paso de ahora, nunca el del siguiente: si el de ahora ya se usó, se espera a que
    // llegue el siguiente. Fiarse de la tolerancia de authentik (un paso adelante) dejaba entradas
    // colgadas en la etapa del código, de vez en cuando.
    while (pasoTotp() <= ultimo) await new Promise((r) => setTimeout(r, 500));
    const paso = pasoTotp();
    writeFileSync(ruta, String(paso));
    return { codigo: codigoTotp(secretosDe(u).totp, paso), paso };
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

/**
 * El guion de `ak shell` que pone el secreto del cliente del lector: llega por la entrada estándar.
 * Solo base64url (se comprueba), dentro de un literal de Python.
 */
export function guionClienteLector(secreto: string): string {
  if (!/^[A-Za-z0-9_-]{43}$/.test(secreto)) throw new Error("el secreto tiene otra forma");
  return [
    "from authentik.providers.oauth2.models import OAuth2Provider",
    `p = OAuth2Provider.objects.get(client_id='${CLIENTE_LECTOR}', client_type='confidential')`,
    `p.client_secret = '${secreto}'`,
    "p.save()",
    "print('cliente: ' + p.client_id)",
    "",
  ].join("\n");
}

/** Un objeto que tiene que existir en authentik: [modelo, campo, valor], como un !Find del blueprint. */
export type Buscado = [modelo: string, campo: string, valor: string];

/**
 * Lo que el blueprint busca con !Find: objetos que no crea él, sino authentik al arrancar (los
 * alcances de OAuth2, del blueprint del sistema system/providers-oauth2.yaml; el certificado, de
 * authentik.crypto). Cada !Find, en la forma [modelo, [campo, valor]]; uno en otra forma es un error, no
 * un objeto que no se espera.
 */
export function buscadosPorBlueprint(texto: string): Buscado[] {
  const forma =
    /!Find\s*\[\s*([a-z0-9_]+\.[a-z0-9_]+)\s*,\s*\[\s*([a-z_]+)\s*,\s*(?:"([^"\n]*)"|([^\s,"\]]+))\s*\]\s*,?\s*\]/g;
  const buscados = [...texto.matchAll(forma)].map((m): Buscado => [
    m[1] ?? "",
    m[2] ?? "",
    m[3] ?? m[4] ?? "",
  ]);
  const todos = texto.match(/!Find\b/g)?.length ?? 0;
  if (buscados.length !== todos) {
    throw new Error(
      `el blueprint tiene ${String(todos)} !Find y solo se leen ${String(buscados.length)}`,
    );
  }
  // Cada uno una vez (los dos proveedores buscan los mismos).
  const vistos = new Set<string>();
  return buscados.filter((b) => {
    const k = JSON.stringify(b);
    if (vistos.has(k)) return false;
    vistos.add(k);
    return true;
  });
}

/**
 * akadmin, que crea el blueprint del sistema system/bootstrap.yaml: el guion de los usuarios le pone
 * una contraseña al azar (guionUsuarios), y si aún no está, no se la pone.
 */
export const AKADMIN: Buscado = ["authentik_core.user", "username", "akadmin"];

/** Cuánto se espera, como mucho, a que authentik termine su arranque (un authentik nuevo: minutos). */
export const PLAZO_ARRANQUE_MS = 600_000;

/**
 * El guion de `ak shell` que espera, como mucho `plazoS` segundos, a que existan los `buscados`, y
 * dice cuáles faltan y cuánto esperó (la línea «arranque: {…}»). Lo crean los blueprints del sistema,
 * que aplica el trabajador de authentik después de arrancar: con el servidor y el trabajador sanos y
 * /-/health/ready/ en 200, un authentik nuevo aún no los tiene (el blueprint no se aplicaba: «Invalid
 * pk "None"»). Mira la base cada 2 s, sin volver a arrancar Django.
 */
export function guionArranque(buscados: Buscado[], plazoS: number): string {
  if (!Number.isInteger(plazoS) || plazoS < 1) throw new Error(`no es un plazo: ${String(plazoS)}`);
  const json = JSON.stringify(buscados);
  if (!/^[A-Za-z0-9_\-./ [\]",]*$/.test(json))
    throw new Error("los buscados tienen otros caracteres");
  return [
    "import json, time",
    "from django.apps import apps",
    `buscados = json.loads('${json}')`,
    "modelos = [apps.get_model(m) for m, _, _ in buscados]",
    "inicio = time.monotonic()",
    "while True:",
    "    faltan = [b for b, m in zip(buscados, modelos) if not m.objects.filter(**{b[1]: b[2]}).exists()]",
    `    if not faltan or time.monotonic() - inicio >= ${String(plazoS)}:`,
    "        break",
    "    time.sleep(2)",
    "print('arranque: ' + json.dumps({'faltan': faltan, 'espera_s': round(time.monotonic() - inicio)}))",
    "",
  ].join("\n");
}

/** Lo que configurar hace en el trabajador de authentik (las pruebas ponen el suyo). */
export interface Trabajador {
  /** `ak apply_blueprint mae-web/mae-web.yaml`, con los puertos (PUERTOS_BLUEPRINT): lo que dice. */
  aplicarBlueprint(puertos: Record<string, string>): Promise<string>;
  /** `ak shell` con `guion` por la entrada estándar: lo que escribe. */
  shell(guion: string): Promise<string>;
}

/** El contenedor de un servicio del proyecto de authentik (lo pone scripts/entorno.sh). */
function contenedor(variable: "MAE_WEB_CONTENEDOR_TRABAJADOR"): string {
  const c = process.env[variable];
  if (!c || !/^[0-9a-f]{12,64}$/.test(c))
    throw new Error(`falta ${variable} (lo pone scripts/entorno.sh)`);
  return c;
}

/** El trabajador de authentik de verdad, por `docker exec`. */
function trabajadorDocker(): Trabajador {
  const c = contenedor("MAE_WEB_CONTENEDOR_TRABAJADOR");
  return {
    aplicarBlueprint: (puertos) =>
      docker([
        "exec",
        ...Object.entries(puertos).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
        c,
        "ak",
        "apply_blueprint",
        "mae-web/mae-web.yaml",
      ]),
    // El guion (con los secretos, si los lleva) por la entrada estándar; en los argumentos, solo cómo
    // leerlo.
    shell: (guion) =>
      docker(["exec", "-i", c, "ak", "shell", "-c", "import sys; exec(sys.stdin.read())"], guion),
  };
}

/**
 * Espera a que authentik tenga lo que el blueprint y el guion de los usuarios necesitan y no crean
 * (buscadosPorBlueprint y AKADMIN), como mucho `plazoMs`. Devuelve los segundos que esperó; si se
 * acaba el plazo, un error que dice qué falta.
 */
export async function esperarArranqueDelTrabajador(
  t: Trabajador,
  blueprint: string,
  plazoMs = PLAZO_ARRANQUE_MS,
): Promise<number> {
  const buscados = [...buscadosPorBlueprint(blueprint), AKADMIN];
  const plazoS = Math.ceil(plazoMs / 1000);
  // El plazo lo cumple el guion: mira por última vez al acabarlo y lo dice.
  const r = await t.shell(guionArranque(buscados, plazoS));
  const linea = r.split("\n").find((l) => l.startsWith("arranque: "));
  if (linea === undefined) throw new Error("ak shell no dijo si authentik terminó su arranque");
  const { faltan, espera_s } = JSON.parse(linea.slice("arranque: ".length)) as {
    faltan: unknown;
    espera_s: unknown;
  };
  if (!Array.isArray(faltan) || typeof espera_s !== "number") {
    throw new Error("ak shell no dijo bien si authentik terminó su arranque");
  }
  if (faltan.length > 0) {
    const lista = faltan.map((b) => (Array.isArray(b) ? b.join(" ") : String(b))).join("; ");
    throw new Error(
      `authentik no terminó su arranque en ${String(plazoS)} s: faltan ${lista} (los crea su ` +
        "trabajador al arrancar, con los blueprints del sistema: mira su registro)",
    );
  }
  return espera_s;
}

const FICHERO_BLUEPRINT = join(RAIZ, "desarrollo", "authentik", "mae-web.yaml");

/**
 * Espera al arranque de authentik (esperarArranqueDelTrabajador), aplica el blueprint y pone las
 * contraseñas y los TOTP de los usuarios de prueba. Devuelve los segundos que esperó al arranque.
 */
/** Los puertos que lee el blueprint (!Env), de las variables del mismo nombre o los de omisión. */
export function puertosBlueprint(): Record<string, string> {
  return {
    MAE_WEB_PUERTO: String(puertoDe("MAE_WEB_PUERTO", 5179)),
    MAE_WEB_PUERTO_LECTOR: String(puertoLector()),
    MAE_WEB_PUERTO_DEMONIO_LECTOR: String(puertoDemonioLector()),
  };
}

export async function configurar(
  t: Trabajador = trabajadorDocker(),
  datos: () => Record<string, SecretosUsuario> = () =>
    Object.fromEntries(USUARIOS.map((u) => [u, secretosDe(u)])),
  plazoMs = PLAZO_ARRANQUE_MS,
  secreto: () => string = secretoLector,
): Promise<number> {
  const puertos = puertosBlueprint();
  const espera = await esperarArranqueDelTrabajador(
    t,
    readFileSync(FICHERO_BLUEPRINT, "utf8"),
    plazoMs,
  );
  // `ak apply_blueprint` sale con 0 aunque el blueprint no se aplique: se mira lo que dice.
  const salida = await t.aplicarBlueprint(puertos);
  if (/error|failed|warning/i.test(salida)) {
    throw new Error(`el blueprint no se aplicó:\n${salida.slice(-3000)}`);
  }
  const r = await t.shell(guionUsuarios(datos()));
  if (!r.includes(`usuarios: ${[...USUARIOS].sort().join(", ")}`)) {
    throw new Error("ak shell no dijo que pusiera los usuarios");
  }
  const c = await t.shell(guionClienteLector(secreto()));
  if (!c.includes(`cliente: ${CLIENTE_LECTOR}`)) {
    throw new Error("ak shell no dijo que pusiera el secreto del cliente del lector");
  }
  return espera;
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
  return trabajadorDocker().shell(guion);
}

/** Los grupos de prueba que una prueba puede cambiar: los dos del blueprint, ninguno más. */
const GRUPOS_DE_PRUEBA: readonly string[] = [GRUPO_APLICACION, GRUPO_DEMONIO];

/**
 * El guion de `ak shell` que mete a `u` en `grupo` (`dentro`) o lo saca, y después lo lee: dice
 * «grupo: dentro» o «grupo: fuera» según lo que haya en la base, no según lo que se pidió. Solo los
 * usuarios y los grupos de prueba (se comprueba: van dentro de un literal de Python).
 */
export function guionGrupo(u: Usuario, grupo: string, dentro: boolean): string {
  if (!(USUARIOS as readonly string[]).includes(u))
    throw new Error(`no es un usuario de prueba: ${u}`);
  if (!GRUPOS_DE_PRUEBA.includes(grupo)) throw new Error(`no es un grupo de prueba: ${grupo}`);
  return [
    "from authentik.core.models import Group, User",
    `u = User.objects.get(username='${u}', path='mae-web-pruebas')`,
    `g = Group.objects.get(name='${grupo}')`,
    dentro ? "g.users.add(u)" : "g.users.remove(u)",
    "print('grupo: ' + ('dentro' if g.users.filter(pk=u.pk).exists() else 'fuera'))",
    "",
  ].join("\n");
}

/** Lo que dijo el guion de guionGrupo: «dentro», «fuera», o null si no lo dijo. */
export function leerGrupo(salida: string): "dentro" | "fuera" | null {
  const m = /^grupo: (dentro|fuera)$/m.exec(salida);
  return m?.[1] === "dentro" || m?.[1] === "fuera" ? m[1] : null;
}

/**
 * Mete a `u` en `grupo` o lo saca, en el authentik de las pruebas, y comprueba en la base que quedó
 * así. Para las pruebas que cambian quién está en un grupo (oidc-revocacion.spec.ts): las de OIDC
 * corren de una en una (playwright.config.ts), y cada una deja el grupo como estaba.
 */
export async function ponerEnGrupo(u: Usuario, grupo: string, dentro: boolean): Promise<void> {
  const quedo = leerGrupo(await akShell(guionGrupo(u, grupo, dentro)));
  if (quedo !== (dentro ? "dentro" : "fuera")) {
    throw new Error(
      `${u} no quedó ${dentro ? "dentro de" : "fuera de"} ${grupo} (ak shell: ${quedo ?? "?"})`,
    );
  }
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const [orden] = process.argv.slice(2);
  try {
    if (orden === "preparar") {
      const nuevos = await preparar();
      if (nuevos.length > 0) console.log(`authentik: secretos nuevos: ${nuevos.join(", ")}`);
    } else if (orden === "configurar") {
      await esperarArranque();
      const espera = await configurar();
      await esperar();
      console.log(`authentik: configurado (su arranque, listo tras esperarlo ${String(espera)} s)`);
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
