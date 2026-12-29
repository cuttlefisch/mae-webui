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
//   (con --editor, también el editor; con --componentes, los componentes del lector, MAE #1013)
//
// Siembra una KB pequeña propia (KB_LECTOR: dos páginas, un enlace, una etiqueta) y da de alta una
// huella de usar y tirar como lectora; vincular una cuenta del proveedor a esa huella es `vincular`
// (la CLI del operador, `mae-daemon binding bind`): un token del proveedor sin vincular no ve nada
// (404), como en un despliegue real.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { RAIZ } from "./entorno.ts";
import { ficheroDeRegistro } from "./registros-entorno.ts";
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

/** Los ficheros de un directorio de componentes del repositorio (nombre → texto), p. ej. «componentes/documentos». */
export function componentesDe(ruta: string): Record<string, string> {
  const dir = join(RAIZ, ruta);
  return Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), "utf8")]));
}

/** Documentos de ejemplo para los componentes de los documentos (componentes/documentos/identificacion.html). */
export const DOCUMENTOS_EJEMPLO = {
  vigente: {
    id: "5e1ec70a-0000-4000-8000-0000000000a1",
    titulo: "Procedimiento de prueba",
    codigo: "PRU-PR-01",
    revision: "2",
  },
  raro: { id: "5e1ec70a-0000-4000-8000-0000000000a2", titulo: "Documento con un estado raro" },
  /**
   * Un ID con lo que una ruta lee de otra forma (%, /, \, ?, #) y con & y +: el enlace «Editar» lo
   * lleva entero (ADR-0020).
   */
  simbolos: { id: "5e1ec70a-a&b#c%25d+e/f\\g?h", titulo: "Un nodo con símbolos en su ID" },
} as const;

/** Las páginas org de DOCUMENTOS_EJEMPLO (ruta → texto), para paginasExtra. */
export function paginasDocumentos(): Record<string, string> {
  const { vigente, raro, simbolos } = DOCUMENTOS_EJEMPLO;
  return {
    "vigente.org": `:PROPERTIES:\n:ID: ${vigente.id}\n:CODIGO: ${vigente.codigo}\n:REVISION: ${vigente.revision}\n:VIGENCIA: en-vigor\n:END:\n#+title: ${vigente.titulo}\n#+filetags: :${ETIQUETA_LECTOR}:\n\nEl cuerpo del procedimiento.\n`,
    "raro.org": `:PROPERTIES:\n:ID: ${raro.id}\n:VIGENCIA: a-medias\n:END:\n#+title: ${raro.titulo}\n\nOtro cuerpo.\n`,
    "simbolos.org": `:PROPERTIES:\n:ID: ${simbolos.id}\n:END:\n#+title: ${simbolos.titulo}\n\nUn cuerpo.\n`,
  };
}

/** El directorio de los componentes del lector, dentro del del demonio (solo con `componentes`). */
export const DIR_COMPONENTES = "componentes";
/** La página que emite el componente «versions»: /kb/<KB_LECTOR>/site/<nombre>. */
export const PAGINA_COMPONENTE = { nombre: "changes", titulo: "Site changes" } as const;

/**
 * Los componentes del operador del lector (MAE #1013, ADR-119 enmienda 4), fichero → texto: dos del
 * ejemplo de MAE (docs/verification/fixtures/components/slots/ en 5175dee8), tal cual salvo
 * versions.json (sin comillas escapadas) y la cita de ADR-119 en dos comentarios (sin su apartado). copy-link (header-row, un guion y una hoja: un enlace a la
 * página que el guion cambia por un botón «Copy link») y versions (left-panel-footer, la misma hoja, sus
 * datos y la página PAGINA_COMPONENTE). Solo con la opción `componentes` de arrancarDemonioLector: un
 * componente que no carga para el arranque del demonio, y así no toca las demás pruebas del lector.
 */
export function componentesLector(): Record<string, string> {
  return {
    "components.toml": `# Dos componentes del ejemplo de MAE (docs/verification/fixtures/components/slots/components.toml).
[[component]]
name = "copy-link"
slot = "header-row"
template = "copy-link.html"
script = "copy-link.js"
stylesheet = "components.css"
attributes = ["role"]

[[component]]
name = "versions"
slot = "left-panel-footer"
template = "version-footer.html"
stylesheet = "components.css"

[component.data]
file = "versions.json"
list = true
fields = { version = "string", date = "date", summary = "string?" }

[component.page]
name = "changes"
title = "Site changes"
template = "site-changes.html"
`,
    "copy-link.html": `{# P-162. A plain link to this page, which works and can be copied without
   JavaScript; the behaviour (copy-link.js) adds a copy button. #}
<span class="site-copy-link">
<a class="site-copy-link-anchor" href="{{ page.url }}">Link to this page</a>
<span class="site-copy-link-status" role="status"></span>
</span>
`,
    "copy-link.js": `// P-162: copy a link to the page, and to each addressable section heading.
//
// Progressive enhancement (MAE ADR-119): the template writes a plain link to
// the page, which works and can be copied without JavaScript. This behaviour
// keeps that link's address, hides the link and puts a copy button in its
// place, and adds one button per addressable section heading. It registers
// with the router (D18: \`mae.site.register({id, init(ctx) -> cleanup})\`),
// runs once per navigation and is cleaned up before the next (P-156). It
// builds DOM and never writes HTML, as the router's Trusted Types policy
// requires.
//
// The router is loaded before this script (module scripts run in document
// order), so \`mae.site\` exists when it runs; without the router (no
// JavaScript site at all) the link stays a link.

const COPY_LABEL = "Copy link";
const STATUS_COPIED = "Link copied.";
const STATUS_MANUAL = "Copy this link: ";
const SECTION_LABEL = "Copy a link to this section";

async function copy(win, url, status) {
  try {
    if (!win.navigator.clipboard) throw new Error("no clipboard");
    await win.navigator.clipboard.writeText(url);
    status.textContent = STATUS_COPIED;
  } catch {
    // No clipboard (an insecure origin, or permission refused): show the
    // address as text the reader can select.
    status.textContent = STATUS_MANUAL + url;
  }
}

function button(doc, className, text, label) {
  const b = doc.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = text;
  if (label) b.setAttribute("aria-label", label);
  return b;
}

export function init(ctx) {
  const doc = ctx.root;
  const win = doc.defaultView;
  const control = doc.querySelector(".site-copy-link");
  const anchor = control?.querySelector("a.site-copy-link-anchor[href]");
  const status = control?.querySelector(".site-copy-link-status");
  if (!win || !anchor || !status) return undefined;
  const page = new URL(anchor.getAttribute("href"), win.location.href).href;
  const main = button(doc, "site-copy-link-button", COPY_LABEL);
  main.addEventListener("click", () => copy(win, page, status), { signal: ctx.signal });
  anchor.hidden = true;
  anchor.after(main);

  const added = [main];
  for (const h of doc.querySelectorAll("h2[id], h3[id], h4[id], h5[id], h6[id]")) {
    if (h.id.startsWith("mae-")) continue; // the chrome's, not a section
    const b = button(doc, "site-copy-link-section", "#", SECTION_LABEL);
    const at = page + "#" + encodeURIComponent(h.id);
    b.addEventListener("click", () => copy(win, at, status), { signal: ctx.signal });
    h.append(b);
    added.push(b);
  }
  return () => {
    for (const b of added) b.remove();
    anchor.hidden = false;
    status.textContent = "";
  };
}

globalThis.mae?.site?.register({ id: "copy-link", init });
`,
    "components.css": `/* Styles for the example slot components (MAE ADR-119: the palette's tokens
   only). */

.site-state-badge {
  display: inline-block;
  margin: 0 0 0.75rem;
  padding: 0.1rem 0.5rem;
  border: 1px solid var(--ui-accent);
  border-radius: 0.25rem;
  color: var(--ui-foreground);
  background: var(--ui-panel);
}

.site-state-unknown {
  border-style: dashed;
  color: var(--ui-muted);
}

.site-copy-link-button,
.site-copy-link-section {
  font: inherit;
  color: var(--ui-link);
  background: none;
  border: 1px solid var(--ui-muted);
  border-radius: 0.25rem;
  cursor: pointer;
}

.site-copy-link-section {
  margin-inline-start: 0.5rem;
  font-size: 0.75em;
}

.site-copy-link-status {
  margin-inline-start: 0.5rem;
  color: var(--ui-muted);
}

.site-version-footer {
  margin: 0;
  font-size: 0.875rem;
  color: var(--ui-muted);
}

/* P-163: hidden on narrow screens. */
@media (max-width: 48rem) {
  .site-version-footer {
    display: none;
  }
}
`,
    "version-footer.html": `{# P-163. The newest version, linking to the site-changes page. #}
{% if data %}
{% set latest = (data | sort(attribute="date", reverse=true)) | first %}
<p class="site-version-footer"><a href="{{ site.pages.changes }}">Version {{ latest.version }}</a></p>
{% endif %}
`,
    "site-changes.html": `{# P-160. Every version, newest first, with its date. #}
<ol class="site-changes">
{% for v in data | sort(attribute="date", reverse=true) %}
<li><time datetime="{{ v.date }}">{{ v.date }}</time> <strong>{{ v.version }}</strong>{% if v.summary %}: {{ v.summary }}{% endif %}</li>
{% endfor %}
</ol>
`,
    "versions.json": `[
  { "version": "1.0", "date": "2026-01-15", "summary": "First published version." },
  { "version": "1.1", "date": "2026-03-02", "summary": "New section on <review> & approval." },
  { "version": "2.0", "date": "2026-09-30" }
]
`,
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
  editor?: {
    origen: string;
    topeSesionS: number;
    /**
     * Como en producción: el demonio niega toda operación de contenido sin firmar
     * ([collab.auth] require_signed_content_ops; docs/despliegue.org).
     */
    firmaObligatoria?: boolean;
  };
  /** Los componentes del lector (componentesLector), en <dir>/DIR_COMPONENTES: solo si es true. */
  componentes?: boolean;
  /** Las portadas de otras KB ([oauth.site_home]): kb-id → id de su página (KbExtra.portada). */
  portadas?: Readonly<Record<string, string>>;
  /**
   * Lectores por el claim de grupos del token al entrar (MAE #1294, ADR-117 enmienda 2;
   * [directory] source = "claims"): kb-id → los grupos que la leen, como en producción.
   */
  lectoresPorClaim?: Readonly<Record<string, readonly string[]>>;
  /**
   * El segundo factor de los actos controlados (ADR-113 E8; [oauth] second_factor_amr): «mfa», el que
   * trae la entrada de authentik de pruebas (amr ["pwd", "mfa"], desarrollo/authentik/mae-web.yaml).
   * Sin él, una política con approval_requires_mfa no se puede ni poner. La ventana, 15 minutos: una
   * prueba entra al principio y actúa minutos después (en producción, la del operador).
   */
  segundoFactor?: boolean;
}): string {
  const puerto = puertoValido(o.puerto);
  const pa = puertoValido(o.puertoAuthentik);
  const extra = o.editor === undefined ? [] : [o.editor.origen];
  const portadas = Object.entries(o.portadas ?? {}).filter(([kb]) => kb !== KB_LECTOR);
  for (const v of [
    o.dir,
    KB_LECTOR,
    PAGINAS_LECTOR.portada.id,
    TITULO_SITIO_LECTOR,
    ...extra,
    ...portadas.flat(),
    ...Object.entries(o.lectoresPorClaim ?? {}).flat(2),
  ])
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
          // Los adjuntos de las revisiones (ADR-115: GET, HEAD y POST /kb/<kb-id>/blobs), que el
          // servidor pasa en /_/kb/<kb>/blobs. Por omisión están apagados; piden collab, que está.
          "attachments_enabled = true",
        ];
  return [
    "[collab]",
    "enabled = true",
    'bind = "127.0.0.1:0"',
    "[collab.auth]",
    'mode = "key"',
    ...(o.editor?.firmaObligatoria === true ? ["require_signed_content_ops = true"] : []),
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
    ...(o.segundoFactor === true
      ? ['second_factor_amr = ["mfa"]', "second_factor_max_age_secs = 900"]
      : []),
    "site_enabled = true",
    'site_locale = "es-ES"',
    ...delEditor,
    // La portada de la KB y el título del sitio, de la configuración (MAE #1002).
    "[oauth.site_home]",
    `"${KB_LECTOR}" = "${PAGINAS_LECTOR.portada.id}"`,
    ...portadas.map(([kb, id]) => `"${kb}" = "${id}"`),
    "[oauth.site_title]",
    `"${KB_LECTOR}" = "${TITULO_SITIO_LECTOR}"`,
    // Los componentes (MAE #1013): un directorio por KB; uno que no carga para el arranque.
    ...(o.componentes === true
      ? ["[oauth.site_components]", `"${KB_LECTOR}" = "${o.dir}/${DIR_COMPONENTES}"`]
      : []),
    // Los lectores por el claim del grupo (MAE #1294): nada se guarda; cada petición, por su token.
    ...(o.lectoresPorClaim === undefined
      ? []
      : [
          "[directory]",
          'source = "claims"',
          "[directory.kbs]",
          ...Object.entries(o.lectoresPorClaim).map(
            ([kb, grupos]) => `"${kb}" = [${grupos.map((g) => `"${g}"`).join(", ")}]`,
          ),
        ]),
    "",
  ].join("\n");
}

/** Lo que vale el commit fijado (desarrollo/fijado.env). */
export function commitFijado(): string {
  const m = /^MAE_COMMIT=([0-9a-f]{40})$/m.exec(
    readFileSync(join(RAIZ, "desarrollo", "fijado.env"), "utf-8"),
  );
  if (!m?.[1]) throw new Error("desarrollo/fijado.env no dice MAE_COMMIT");
  return m[1];
}

/**
 * Por qué falló una orden de execFile: su código de salida, o la señal que la paró (al pasar el plazo,
 * SIGTERM), y lo que dejó en stderr, que puede venir vacío.
 */
export function causaDelFallo(
  error: { killed?: boolean; signal?: NodeJS.Signals | null; code?: number | string | null },
  avisos: string,
  plazo: number,
): string {
  const causa =
    error.killed === true || error.signal
      ? `parada por ${error.signal ?? "una señal"}${error.killed === true ? ` (plazo de ${String(plazo)} ms)` : ""}`
      : `código ${String(error.code ?? "desconocido")}`;
  const texto = avisos.trim();
  return texto ? `${causa}: ${texto}` : causa;
}

/** Ejecuta una orden y da su salida; si falla, el error dice por qué (causaDelFallo). */
export function ejecutar(
  orden: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
  plazo = 60_000,
): Promise<string> {
  return new Promise((bien, mal) => {
    execFile(orden, args, { timeout: plazo, env }, (error, salida, avisos) => {
      if (error)
        mal(
          new Error(
            `${orden} ${args.slice(0, 2).join(" ")}: ${causaDelFallo(error, avisos, plazo)}`,
          ),
        );
      else bien(salida);
    });
  });
}

/** Lo que binarioDelDemonio pide a docker (en las pruebas, otro). */
export type Docker = (args: string[]) => Promise<string>;

/** Dónde se guarda el binario sacado de cada imagen: .cache/demonio-bin/<id de la imagen>/mae-daemon. */
export const DIR_BINARIOS = join(RAIZ, ".cache", "demonio-bin");

/**
 * Copia mae-daemon de la imagen del entorno en el commit fijado a `destino`. Se saca de la imagen una
 * vez por imagen (docker create, cp y rm) y se guarda por su id: cada arranque después solo lo copia.
 * Con la máquina cargada, docker create pasó de su plazo de 60 s dos veces en seis arranques (28/12),
 * y cada prueba del entorno arrancaba uno. El guardado se escribe aparte y se renombra: uno a medias
 * nunca se usa.
 *
 * `exacta`: la imagen que construyó el entorno (MAE_WEB_IMAGEN_DEMONIO, de scripts/entorno.sh: el commit
 * y la huella de la configuración del demonio). Sin ella (null), la del commit fijado, si hay una sola:
 * dos son dos configuraciones, y no se elige a ciegas.
 */
export async function binarioDelDemonio(
  destino: string,
  docker: Docker = (args) => ejecutar("docker", args),
  dirBinarios: string = DIR_BINARIOS,
  exacta: string | null = process.env["MAE_WEB_IMAGEN_DEMONIO"] ?? null,
): Promise<void> {
  const prefijo = `mae-web-demonio:${commitFijado().slice(0, 12)}-`;
  const imagenes = (
    await docker(["images", "--format", "{{.Repository}}:{{.Tag}} {{.ID}}", "mae-web-demonio"])
  )
    .split("\n")
    .map((l) => l.trim().split(" "))
    .filter(([nombre]) => (exacta === null ? nombre?.startsWith(prefijo) : nombre === exacta));
  if (imagenes.length > 1)
    throw new Error(
      `hay más de una imagen ${prefijo}… (dos imágenes del mismo commit): MAE_WEB_IMAGEN_DEMONIO dice cuál`,
    );
  const [imagen, id] = imagenes[0] ?? [];
  if (imagen === undefined)
    throw new Error(`no hay imagen ${exacta ?? `${prefijo}…`}: scripts/entorno.sh construir`);
  // El id, como lo da docker (sha256:… o sus 12 primeras cifras): solo cifras hexadecimales y «:».
  if (id === undefined || !/^(sha256:)?[0-9a-f]{12,64}$/.test(id))
    throw new Error(`docker no dio el id de ${imagen}`);
  const dir = join(dirBinarios, id.replace("sha256:", ""));
  const guardado = join(dir, "mae-daemon");
  if (!existsSync(guardado)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const aparte = join(dir, `mae-daemon.${String(process.pid)}.${randomBytes(4).toString("hex")}`);
    const contenedor = (await docker(["create", imagen])).trim();
    try {
      await docker(["cp", "-q", `${contenedor}:/usr/local/bin/mae-daemon`, aparte]);
    } finally {
      await docker(["rm", "-f", contenedor]);
    }
    chmodSync(aparte, 0o755);
    // Si otro lo guardó mientras, el suyo vale igual (la misma imagen): renameSync lo sustituye entero.
    renameSync(aparte, guardado);
    // Los de otras imágenes (otro commit fijado, otra construcción) ya no se usan: uno solo guardado.
    for (const otro of readdirSync(dirBinarios))
      if (join(dirBinarios, otro) !== dir)
        rmSync(join(dirBinarios, otro), { recursive: true, force: true });
  }
  copyFileSync(guardado, destino);
  chmodSync(destino, 0o755);
}

/** Otra KB del demonio del lector (arrancarDemonioLector, kbsExtra). */
export interface KbExtra {
  kb: string;
  /** Sus ficheros org (ruta → texto). */
  paginas: Record<string, string>;
  /** El papel de las huellas editoras en ella; sin él, no son miembros. */
  papel?: "editor" | "viewer";
  /** Su portada, la que declara el operador ([oauth.site_home]): el id de una de sus páginas. */
  portada?: string;
  /**
   * Quien escribió sus páginas, atestiguado por el operador (`kb seed --author`, una huella): lo que la
   * revisión sabe de sus autores. Sin él, sus autores no se saben (authors_unknown al aprobar).
   */
  autor?: string;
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
  /**
   * La CLI, sin fallar por la salida: su código, lo que imprime y sus avisos. Para las órdenes que dicen algo con el
   * código (`kb seed --update --dry-run`: 1 si no se aplicaría, con su informe en la salida).
   */
  cliCon(args: string[]): Promise<{ codigo: number; salida: string; avisos: string }>;
  /** El repositorio git del que se sembró KB_LECTOR (etiqueta v1): para sembrar otra revisión encima. */
  repo: string;
  /**
   * Para el demonio sin borrar nada: con él parado, la CLI abre el almacén ella sola (kb export, o kb seed
   * --update sin demonio). `cerrar` borra después, como siempre.
   */
  parar(): Promise<void>;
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
    editor?: {
      origen: string;
      topeSesionS: number;
      /**
       * Huellas editoras de KB_LECTOR de más (claves de verdad, con su parte privada en quien las da:
       * los flujos que firman, pruebas/flujos/clave-prueba.ts), dadas de alta antes de arrancar.
       */
      editoras?: readonly string[];
      /** Toda operación de contenido firmada, como en producción (configuracionLector). */
      firmaObligatoria?: boolean;
    };
    /**
     * Con componentes del lector: true, los del ejemplo de MAE (componentesLector); o los ficheros que
     * se den (nombre → texto), como los de los documentos (componentesDe("componentes/documentos")).
     */
    componentes?: true | Record<string, string>;
    /** Páginas org de más en la KB del lector (ruta → texto), además de fijacionLector(). */
    paginasExtra?: Record<string, string>;
    /**
     * Otras KB del mismo demonio, sembradas como la del lector (el flujo 8, cambiar de KB, necesita más
     * de una KB de la misma persona). Con `editor`, sus huellas editoras son miembros de cada una con
     * su `papel`; sin papel, de ninguna: el alta se da con el demonio en marcha (`kb member add`, por
     * el socket de operador), como un acceso nuevo.
     */
    kbsExtra?: readonly KbExtra[];
    /** Lectores por el claim del grupo (configuracionLector): kb-id → grupos. */
    lectoresPorClaim?: Readonly<Record<string, readonly string[]>>;
    /** El segundo factor de los actos controlados (configuracionLector). */
    segundoFactor?: boolean;
    /**
     * Una carpeta para su salida (desarrollo/registros-entorno.ts): demonio.log, con lo que escribe
     * (stdout y stderr). Sin ella, se tira, como antes.
     */
    registros?: string;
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
  const parar = async () => {
    if (hijo && hijo.exitCode === null) {
      const h = hijo;
      await new Promise<void>((bien) => {
        h.once("exit", () => {
          bien();
        });
        h.kill("SIGTERM");
      });
    }
  };
  const cerrar = async () => {
    await parar();
    rmSync(dir, { recursive: true, force: true });
    if (run !== undefined) rmSync(run, { recursive: true, force: true });
  };
  try {
    run = mkdtempSync(join(tmpdir(), "mwl-"));
    // Los datos, también ahí: el socket de operador de MAE (v0.14.217, #1051: kb member con el demonio
    // en marcha) va en $XDG_DATA_HOME/mae/operator/operator.sock, y bajo la copia de trabajo pasaba
    // del tope (las pruebas de OIDC lo vieron: «path must be shorter than SUN_LEN»).
    const datos = join(run, "d");
    mkdirSync(datos, { mode: 0o700 });
    for (const s of [join(run, "mae-daemon.sock"), join(datos, "mae", "operator", "operator.sock")])
      if (Buffer.byteLength(s) > 100)
        throw new Error(`la ruta de un socket es demasiado larga: ${s}`);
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
        componentes: o.componentes !== undefined,
        portadas: Object.fromEntries(
          (o.kbsExtra ?? []).flatMap((k) => (k.portada === undefined ? [] : [[k.kb, k.portada]])),
        ),
        ...(o.lectoresPorClaim === undefined ? {} : { lectoresPorClaim: o.lectoresPorClaim }),
        ...(o.segundoFactor === true ? { segundoFactor: true } : {}),
      }),
      { mode: 0o600 },
    );
    if (o.componentes !== undefined) {
      const dc = join(dir, DIR_COMPONENTES);
      mkdirSync(dc, { mode: 0o700 });
      const ficheros = o.componentes === true ? componentesLector() : o.componentes;
      for (const [f, texto] of Object.entries(ficheros)) {
        if (!/^[a-z0-9][a-z0-9.-]*$/.test(f))
          throw new Error(`no es un nombre de fichero de componente: ${f}`);
        writeFileSync(join(dc, f), texto, { mode: 0o600 });
      }
    }
    const bin = join(dir, "mae-daemon");
    await binarioDelDemonio(bin);
    const env: NodeJS.ProcessEnv = {
      PATH: process.env["PATH"],
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "config"),
      XDG_DATA_HOME: datos,
      XDG_RUNTIME_DIR: run,
    };
    const cli = (args: string[]) => ejecutar(bin, args, env);
    const cliCon = (args: string[]) =>
      new Promise<{ codigo: number; salida: string; avisos: string }>((bien) => {
        execFile(bin, args, { timeout: 60_000, env }, (error, salida, avisos) => {
          const codigo = error === null ? 0 : typeof error.code === "number" ? error.code : -1;
          bien({ codigo, salida, avisos });
        });
      });

    await cli(["identity"]);
    // El modo key pide una clave de cliente autorizada para arrancar collab: una de usar y tirar.
    const clienteClave = generateKeyPairSync("ed25519")
      .publicKey.export({ format: "der", type: "spki" })
      .subarray(-32)
      .toString("base64");
    await cli(["authorize", `mae-ed25519 ${clienteClave} lector-cliente`]);
    // Cada KB: sus ficheros, en un commit con etiqueta en su propio repositorio (lo que lee kb seed).
    const sembrar = async (
      repo: string,
      ficheros: Record<string, string>,
      kb: string,
      autor?: string,
    ) => {
      mkdirSync(repo, { recursive: true, mode: 0o700 });
      for (const [ruta, texto] of Object.entries(ficheros)) {
        // Una ruta con carpetas (una página por fichero, en las de su origen): sus carpetas, antes. Nunca
        // fuera del repositorio de la KB.
        const destino = join(repo, ruta);
        if (relative(repo, destino).startsWith("..") || isAbsolute(relative(repo, destino)))
          throw new Error(`página fuera de su KB: ${ruta}`);
        mkdirSync(dirname(destino), { recursive: true, mode: 0o700 });
        writeFileSync(destino, texto);
      }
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
        kb,
        "--plan-hash",
        plan.plan_hash,
        ...(autor === undefined ? [] : ["--author", autor]),
      ]);
    };
    await sembrar(join(dir, "repo"), { ...fijacionLector(), ...o.paginasExtra }, KB_LECTOR);
    for (const [i, k] of (o.kbsExtra ?? []).entries())
      await sembrar(join(dir, `repo-${String(i)}`), k.paginas, k.kb, k.autor);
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
      for (const h of [editora, ...(o.editor.editoras ?? [])])
        await cli(["kb", "member", "add", "--kb-id", KB_LECTOR, "--member", h, "--role", "editor"]);
      for (const k of o.kbsExtra ?? [])
        if (k.papel !== undefined)
          for (const h of [editora, ...(o.editor.editoras ?? [])])
            await cli(["kb", "member", "add", "--kb-id", k.kb, "--member", h, "--role", k.papel]);
    }

    if (o.registros === undefined) {
      hijo = spawn(bin, [], { env, cwd: dir, stdio: ["ignore", "ignore", "ignore"] });
    } else {
      const fd = ficheroDeRegistro(o.registros, "demonio.log");
      try {
        hijo = spawn(bin, [], { env, cwd: dir, stdio: ["ignore", fd, fd] });
      } finally {
        // El hijo tiene su copia del descriptor.
        closeSync(fd);
      }
    }
    const origen = `https://127.0.0.1:${String(puerto)}`;
    await esperarEscucha(origen, readFileSync(ca, "utf-8"), hijo);
    return {
      origen,
      ca,
      lectora,
      ...(editora === undefined ? {} : { editora }),
      cli,
      cliCon,
      repo: join(dir, "repo"),
      parar,
      cerrar,
    };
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
  // Desde MAE v0.14.309 (ADR-098, enmienda 5), desvincular una clave la revoca: no se vincula otra
  // vez (409 key_revoked) hasta que la CLI la «unrevoke». Aquí la misma clave vuelve a la cuenta.
  if (await revocada(d, huella)) await d.cli(["binding", "unrevoke", "--fingerprint", huella]);
  if (await revocada(d, huella)) throw new Error("la clave sigue revocada");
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

/** Si `huella` está entre las claves revocadas del demonio (`binding revoked`, con su cabecera). */
export async function revocada(d: DemonioLector, huella: string): Promise<boolean> {
  const lineas = (await d.cli(["binding", "revoked"])).trim().split("\n");
  if (lineas[0] !== "fingerprint\tissuer\tsubject\trevoked_at")
    throw new Error("binding revoked no empieza por su cabecera");
  return lineas.slice(1).some((l) => l.split("\t")[0] === huella);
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
  // Con --componentes, los del lector (componentesLector); con --documentos, los de los documentos
  // (componentes/documentos) y las páginas de ejemplo de la identificación (paginasDocumentos).
  const documentos = process.argv.includes("--documentos");
  const componentes = documentos
    ? componentesDe("componentes/documentos")
    : process.argv.includes("--componentes")
      ? true
      : undefined;
  const d = await arrancarDemonioLector({
    ...(componentes === undefined ? {} : { componentes }),
    ...(documentos ? { paginasExtra: paginasDocumentos() } : {}),
    ...(conEditor
      ? { editor: { origen: `https://127.0.0.1:${String(puertoLector())}`, topeSesionS: 900 } }
      : {}),
  });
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
