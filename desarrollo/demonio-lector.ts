// SPDX-License-Identifier: GPL-3.0-or-later
// El demonio del lector en local (ADR-0005, enmienda del
// 2026-11-21): el sitio vivo de MAE (ADR-119 L1a, =[oauth] site_enabled=) en
// https://127.0.0.1:<MAE_WEB_PUERTO_DEMONIO_LECTOR> (9478), con los tokens de la aplicación
// mae-web-lector del authentik de desarrollo. El del entorno solo admite el emisor del editor, así que
// el lector tiene el suyo. El binario es el de la imagen del entorno (scripts/entorno.sh construir: el
// repositorio de MAE en el commit de desarrollo/fijado.env), copiado de ella; corre como el candidato de la
// paridad (desarrollo/candidato.sh), con XDG_* en un directorio de usar y tirar.
//
//   node desarrollo/demonio-lector.ts     # el demonio, la KB sembrada y usuario1 vinculada, hasta Ctrl-C
//
// Siembra una KB pequeña propia (KB_LECTOR: dos páginas, un enlace, una etiqueta) y da de alta una
// huella de usar y tirar como lectora; vincular una cuenta del proveedor a esa huella es `vincular`
// (la CLI del operador, `mae-daemon binding bind`): un token del proveedor sin vincular no ve nada
// (404), como en un despliegue real.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RAIZ } from "./entorno.ts";
import {
  APLICACION_LECTOR,
  akShell,
  emisor,
  GRUPO_DEMONIO,
  puertoAuthentik,
  puertoDemonioLector,
  puertoLector,
  type Usuario,
} from "./authentik.ts";
import { crearCertificadoTls } from "./tls-ws.ts";

/** La KB que siembra el demonio del lector. */
export const KB_LECTOR = "lector-pruebas";
/** Sus páginas: la portada enlaza con la otra, y las dos llevan la etiqueta ETIQUETA_LECTOR. */
export const PAGINAS_LECTOR = {
  portada: { id: "5e1ec70a-0000-4000-8000-000000000001", titulo: "Portada del lector" },
  otra: { id: "5e1ec70a-0000-4000-8000-000000000002", titulo: "La otra página" },
} as const;
export const ETIQUETA_LECTOR = "pruebas";
/** El título del sitio de KB_LECTOR ([oauth.site_title]). */
export const TITULO_SITIO_LECTOR = "Sitio del lector";

/** Los ficheros org de la KB del lector (ruta → texto). */
export function fijacionLector(): Record<string, string> {
  const { portada, otra } = PAGINAS_LECTOR;
  const pagina = (id: string, titulo: string, cuerpo: string) =>
    `:PROPERTIES:\n:ID: ${id}\n:END:\n#+title: ${titulo}\n#+filetags: :${ETIQUETA_LECTOR}:\n\n${cuerpo}\n`;
  return {
    "portada.org": pagina(
      portada.id,
      portada.titulo,
      `Esta página enlaza con [[id:${otra.id}][la otra página]].`,
    ),
    "otra.org": pagina(otra.id, otra.titulo, "Una página a la que se llega desde la portada."),
  };
}

/** Un puerto de verdad, o un error. */
function puertoValido(p: number): number {
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error(`no es un puerto: ${String(p)}`);
  return p;
}

/**
 * La configuración del demonio del lector: solo el escucha HTTPS con el sitio vivo, los tokens de la
 * aplicación del lector (su emisor y su JWKS, por el puerto publicado de authentik) y la puerta de
 * grupo del demonio, como el del entorno. collab, que el modo key pide para arrancar, solo en
 * 127.0.0.1 y en un puerto cualquiera.
 */
export function configuracionLector(o: {
  dir: string;
  puerto: number;
  puertoAuthentik: number;
  /**
   * El editor a través del servidor (desarrollo/bff.ts --editor), como al desplegarlo: el mismo
   * demonio da también /ws, kb/query.my_kbs y la vinculación, solo al origen del servidor.
   */
  editor?: { origen: string; topeSesionS: number };
}): string {
  const puerto = puertoValido(o.puerto);
  const pa = puertoValido(o.puertoAuthentik);
  const extra = o.editor === undefined ? [] : [o.editor.origen];
  for (const v of [o.dir, KB_LECTOR, PAGINAS_LECTOR.portada.id, TITULO_SITIO_LECTOR, ...extra])
    if (/["\\\n]/.test(v)) throw new Error(`no cabe en una cadena de TOML: ${v}`);
  if (o.editor !== undefined) {
    if (new URL(o.editor.origen).origin !== o.editor.origen)
      throw new Error(`no es un origen: ${o.editor.origen}`);
    if (!Number.isInteger(o.editor.topeSesionS) || o.editor.topeSesionS < 1)
      throw new Error(`no es un tope: ${String(o.editor.topeSesionS)}`);
  }
  const delEditor =
    o.editor === undefined
      ? []
      : [
          // El editor a través del servidor: mis KB, la vinculación de la página de la clave, y /ws con
          // un token del proveedor vinculado, solo desde las páginas que sirve el servidor.
          "kb_query_enabled = true",
          "identity_binding_enabled = true",
          "ws_enabled = true",
          // MAE solo abre /ws con los tokens propios disponibles (collab en modo key y esto),
          // aunque aquí entren tokens del proveedor vinculados; sin esto, /ws/ticket no existe
          // y la ruta es la sonda del portador.
          "self_issued_tokens_enabled = true",
          `ws_allowed_origins = ["${o.editor.origen}"]`,
          "ws_accept_bound_idp = true",
          `ws_max_idp_session_secs = ${String(o.editor.topeSesionS)}`,
          "ws_renew_lead_secs = 60",
        ];
  return [
    "[collab]",
    "enabled = true",
    'bind = "127.0.0.1:0"',
    "[collab.auth]",
    'mode = "key"',
    "[oauth]",
    "enabled = true",
    `bind = "127.0.0.1:${String(puerto)}"`,
    // La audiencia que pide el lector (desarrollo/authentik/mae-web.yaml, alcance-demonio-lector).
    `canonical_resource_uri = "https://127.0.0.1:${String(puerto)}"`,
    `cert_path = "${o.dir}/tls/cert.pem"`,
    `key_path = "${o.dir}/tls/key.pem"`,
    `jwks_url = "http://localhost:${String(pa)}/application/o/${APLICACION_LECTOR}/jwks/"`,
    // El cliente del JWKS pide alguna CA aunque vaya por http: la del propio escucha.
    `jwks_ca_file = "${o.dir}/tls/cert.pem"`,
    `issuer = "${emisor(pa, APLICACION_LECTOR)}"`,
    'groups_claim = "groups"',
    `allowed_groups = ["${GRUPO_DEMONIO}"]`,
    "site_enabled = true",
    'site_locale = "es-ES"',
    ...delEditor,
    // La portada de la KB y el título del sitio, de la configuración (MAE #1002).
    "[oauth.site_home]",
    `"${KB_LECTOR}" = "${PAGINAS_LECTOR.portada.id}"`,
    "[oauth.site_title]",
    `"${KB_LECTOR}" = "${TITULO_SITIO_LECTOR}"`,
    "",
  ].join("\n");
}

/** Lo que vale el commit fijado (desarrollo/fijado.env). */
function commitFijado(): string {
  const m = /^MAE_COMMIT=([0-9a-f]{40})$/m.exec(
    readFileSync(join(RAIZ, "desarrollo", "fijado.env"), "utf-8"),
  );
  if (!m?.[1]) throw new Error("desarrollo/fijado.env no dice MAE_COMMIT");
  return m[1];
}

function ejecutar(orden: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((bien, mal) => {
    execFile(orden, args, { timeout: 60_000, env }, (error, salida, avisos) => {
      if (error) mal(new Error(`${orden} ${args.slice(0, 2).join(" ")}: ${avisos.trim()}`));
      else bien(salida);
    });
  });
}

/** Copia mae-daemon de la imagen del entorno en el commit fijado a `destino`. */
export async function binarioDelDemonio(destino: string): Promise<void> {
  const prefijo = `mae-web-demonio:${commitFijado().slice(0, 12)}-`;
  const imagenes = (
    await ejecutar("docker", ["images", "--format", "{{.Repository}}:{{.Tag}}", "mae-web-demonio"])
  )
    .split("\n")
    .filter((l) => l.startsWith(prefijo));
  const imagen = imagenes[0];
  if (imagen === undefined)
    throw new Error(`no hay imagen ${prefijo}…: scripts/entorno.sh construir`);
  const contenedor = (await ejecutar("docker", ["create", imagen])).trim();
  try {
    await ejecutar("docker", ["cp", "-q", `${contenedor}:/usr/local/bin/mae-daemon`, destino]);
  } finally {
    await ejecutar("docker", ["rm", "-f", contenedor]);
  }
}

export interface DemonioLector {
  /** https://127.0.0.1:<puerto> */
  origen: string;
  /** El certificado del escucha (PEM, en un fichero): para NODE_EXTRA_CA_CERTS. */
  ca: string;
  /** La huella lectora de KB_LECTOR, la que se vincula a una cuenta. */
  lectora: string;
  /**
   * Con el editor: una huella editora de KB_LECTOR (dada de alta antes de arrancar: con el demonio en
   * marcha, la CLI no puede tocar las KB), para vincularla a una cuenta y editar por /ws.
   */
  editora?: string;
  /** La CLI del demonio, con sus datos. */
  cli(args: string[]): Promise<string>;
  cerrar(): Promise<void>;
}

/** Una huella de usar y tirar, con la forma de las de MAE. */
function huellaNueva(): string {
  return `SHA256:${randomBytes(32).toString("base64").replace(/=+$/, "")}`;
}

/** Espera a que el escucha conteste algo por TLS (con su certificado), o falla. */
async function esperarEscucha(origen: string, ca: string, hijo: ChildProcess): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (hijo.exitCode !== null) throw new Error("el demonio del lector salió al arrancar");
    const ok = await new Promise<boolean>((bien) => {
      const r = request(`${origen}/`, { ca, timeout: 1000 }, (res) => {
        res.resume();
        bien(true);
      });
      r.on("error", () => {
        bien(false);
      });
      r.end();
    });
    if (ok) return;
    await new Promise((b) => setTimeout(b, 200));
  }
  throw new Error("el demonio del lector no contestó");
}

/**
 * Arranca el demonio del lector en un directorio nuevo bajo .cache/demonio-lector (configuración,
 * datos, certificado y registro), con la KB sembrada y una huella lectora. `cerrar` lo para y lo borra.
 */
export async function arrancarDemonioLector(
  o: {
    puerto?: number;
    puertoAuthentik?: number;
    /** Con el editor a través del servidor (configuracionLector). */
    editor?: { origen: string; topeSesionS: number };
  } = {},
): Promise<DemonioLector> {
  const puerto = o.puerto ?? puertoDemonioLector();
  const base = join(RAIZ, ".cache", "demonio-lector");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(base, "d-"));
  // El socket del demonio va en XDG_RUNTIME_DIR, y la ruta de un socket de Unix tiene un tope (108
  // bytes con el nulo): en un directorio temporal corto, no bajo la copia de trabajo.
  let run: string | undefined;
  let hijo: ChildProcess | undefined;
  const cerrar = async () => {
    if (hijo && hijo.exitCode === null) {
      const h = hijo;
      await new Promise<void>((bien) => {
        h.once("exit", () => {
          bien();
        });
        h.kill("SIGTERM");
      });
    }
    rmSync(dir, { recursive: true, force: true });
    if (run !== undefined) rmSync(run, { recursive: true, force: true });
  };
  try {
    run = mkdtempSync(join(tmpdir(), "mwl-"));
    if (Buffer.byteLength(join(run, "mae-daemon.sock")) > 100)
      throw new Error(`la ruta del socket es demasiado larga: ${run}`);
    for (const d of ["config/mae", "data", "tls", "repo"])
      mkdirSync(join(dir, d), { recursive: true, mode: 0o700 });
    const { clave, certificado } = crearCertificadoTls();
    const ca = join(dir, "tls", "cert.pem");
    writeFileSync(ca, certificado, { mode: 0o600 });
    writeFileSync(join(dir, "tls", "key.pem"), clave, { mode: 0o600 });
    writeFileSync(
      join(dir, "config", "mae", "daemon.toml"),
      configuracionLector({
        dir,
        puerto,
        puertoAuthentik: o.puertoAuthentik ?? puertoAuthentik(),
        ...(o.editor === undefined ? {} : { editor: o.editor }),
      }),
      { mode: 0o600 },
    );
    const bin = join(dir, "mae-daemon");
    await binarioDelDemonio(bin);
    const env: NodeJS.ProcessEnv = {
      PATH: process.env["PATH"],
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "config"),
      XDG_DATA_HOME: join(dir, "data"),
      XDG_RUNTIME_DIR: run,
    };
    const cli = (args: string[]) => ejecutar(bin, args, env);

    // La KB: los ficheros, en un commit con etiqueta (lo que lee kb seed).
    const repo = join(dir, "repo");
    for (const [ruta, texto] of Object.entries(fijacionLector()))
      writeFileSync(join(repo, ruta), texto);
    const git = (args: string[]) =>
      ejecutar("git", [
        "-C",
        repo,
        "-c",
        "user.name=lector",
        "-c",
        "user.email=lector@example.invalid",
        ...args,
      ]);
    await git(["init", "-q"]);
    await git(["add", "-A"]);
    await git(["-c", "commit.gpgSign=false", "commit", "-qm", "lector"]);
    await git(["-c", "tag.gpgSign=false", "tag", "v1"]);
    await cli(["identity"]);
    // El modo key pide una clave de cliente autorizada para arrancar collab: una de usar y tirar.
    const clienteClave = generateKeyPairSync("ed25519")
      .publicKey.export({ format: "der", type: "spki" })
      .subarray(-32)
      .toString("base64");
    await cli(["authorize", `mae-ed25519 ${clienteClave} lector-cliente`]);
    const plan = JSON.parse(
      await cli(["kb", "seed", "--dry-run", "--git", repo, "--rev", "v1", "--json"]),
    ) as { plan_hash: string };
    await cli([
      "kb",
      "seed",
      "--git",
      repo,
      "--rev",
      "v1",
      "--kb-id",
      KB_LECTOR,
      "--plan-hash",
      plan.plan_hash,
    ]);
    const lectora = huellaNueva();
    await cli([
      "kb",
      "member",
      "add",
      "--kb-id",
      KB_LECTOR,
      "--member",
      lectora,
      "--role",
      "viewer",
    ]);

    let editora: string | undefined;
    if (o.editor !== undefined) {
      editora = huellaNueva();
      await cli([
        "kb",
        "member",
        "add",
        "--kb-id",
        KB_LECTOR,
        "--member",
        editora,
        "--role",
        "editor",
      ]);
    }

    hijo = spawn(bin, [], { env, cwd: dir, stdio: ["ignore", "ignore", "ignore"] });
    const origen = `https://127.0.0.1:${String(puerto)}`;
    await esperarEscucha(origen, readFileSync(ca, "utf-8"), hijo);
    return { origen, ca, lectora, ...(editora === undefined ? {} : { editora }), cli, cerrar };
  } catch (e) {
    await cerrar();
    throw e;
  }
}

/** La cuenta de `u` en la aplicación del lector: su emisor y su sub (el uid; hashed_user_id). */
export async function cuentaLector(u: Usuario): Promise<{ iss: string; sub: string }> {
  const r = await akShell(
    [
      "from authentik.core.models import User",
      `print('uid=' + User.objects.get(username='${u}', path='mae-web-pruebas').uid)`,
      "",
    ].join("\n"),
  );
  const m = /uid=([0-9a-f]{64})/.exec(r);
  if (!m?.[1]) throw new Error(`ak shell no dio el uid de ${u}`);
  return { iss: emisor(puertoAuthentik(), APLICACION_LECTOR), sub: m[1] };
}

/**
 * Vincula la cuenta `c` a `huella` (la CLI del operador), quitando antes lo que tuviera la una o la
 * otra (una huella va con una sola cuenta), y comprueba en la tabla que quedó así.
 */
export async function vincular(
  d: DemonioLector,
  c: { iss: string; sub: string },
  huella: string,
): Promise<void> {
  await desvincular(d, c);
  if ((await filas(d)).some((f) => f.fingerprint === huella))
    await d.cli(["binding", "unbind", "--fingerprint", huella]);
  await d.cli(["binding", "bind", "--issuer", c.iss, "--subject", c.sub, "--fingerprint", huella]);
  const mias = (await filas(d)).filter((f) => f.issuer === c.iss && f.subject === c.sub);
  if (mias.length !== 1 || mias[0]?.fingerprint !== huella)
    throw new Error("la vinculación no quedó en la tabla");
}

/** Las vinculaciones del demonio (`binding list`, con su cabecera). */
/** La tabla de vinculaciones del demonio (binding list), fila a fila. */
export async function filas(
  d: DemonioLector,
): Promise<{ issuer: string; subject: string; fingerprint: string; bound_by: string }[]> {
  const lineas = (await d.cli(["binding", "list"])).trim().split("\n");
  if (lineas[0] !== "issuer\tsubject\tfingerprint\tkind\tbound_by\tbound_at")
    throw new Error("binding list no empieza por su cabecera");
  return lineas.slice(1).map((l) => {
    const [issuer = "", subject = "", fingerprint = "", , bound_by = ""] = l.split("\t");
    return { issuer, subject, fingerprint, bound_by };
  });
}

/** Quita la vinculación de `c`, si la hay. */
export async function desvincular(
  d: DemonioLector,
  c: { iss: string; sub: string },
): Promise<void> {
  if ((await filas(d)).some((f) => f.issuer === c.iss && f.subject === c.sub))
    await d.cli(["binding", "unbind", "--issuer", c.iss, "--subject", c.sub]);
  if ((await filas(d)).some((f) => f.issuer === c.iss && f.subject === c.sub))
    throw new Error("la vinculación sigue en la tabla");
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  // Con --editor, también para el editor a través del servidor (node desarrollo/bff.ts --editor).
  const conEditor = process.argv.includes("--editor");
  const d = await arrancarDemonioLector(
    conEditor
      ? { editor: { origen: `https://127.0.0.1:${String(puertoLector())}`, topeSesionS: 900 } }
      : {},
  );
  await vincular(d, await cuentaLector("usuario1"), d.lectora);
  console.log(`demonio del lector: ${d.origen} (KB ${KB_LECTOR}; usuario1 vinculada)`);
  console.log(
    `el servidor: NODE_EXTRA_CA_CERTS=${d.ca} node desarrollo/bff.ts${conEditor ? " --editor" : ""}`,
  );
  const parar = () => {
    void d.cerrar().then(() => process.exit(0));
  };
  process.once("SIGINT", parar);
  process.once("SIGTERM", parar);
}
