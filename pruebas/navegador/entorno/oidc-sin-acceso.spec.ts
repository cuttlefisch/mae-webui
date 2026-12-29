// SPDX-License-Identifier: GPL-3.0-or-later
// Quien no debe ver una KB no recibe nada de ella por ninguna ruta del servidor (autorización negativa),
// con el demonio de verdad y las personas de authentik.
// Quien decide si alguien es miembro es el demonio de MAE; lo que decide el servidor es la lista cerrada
// de consultas, la copia de trabajo solo en KB de solo lectura, la vista publicada, la 404 única del
// lector y el adjunto opaco. Esta prueba pide CADA ruta con contenido como cada persona y mira el CUERPO
// de la respuesta, no solo el estado.
//
// Personas (cada una con su sesión de authentik y su clave vinculada en el demonio):
// - usuario1: la lectora de la KB reservada (SEC). Control positivo: cada ruta le da lo suyo, y eso se apunta
//   antes de pedir nada como forastera. Una ruta que no diera nada a nadie no pasa la prueba.
// - dora: del grupo del demonio y miembro de OTRA KB solamente (KB_LECTOR, con la clave lectora). Y, en
//   otra prueba, dora sin clave vinculada (dentro del grupo, sin ser miembro de ninguna KB).
// - usuario3: de authentik pero fuera del grupo del demonio, con una clave vinculada que SÍ es miembro de
//   SEC: la puerta de grupo del demonio tiene que dejarla sin nada.
// usuario2 no entra: authentik no lo deja pasar y no hay sesión que probar.
//
// Rutas que se piden aquí, cada una con su control positivo (lo que recibe usuario1, medido el 22/12 con AUTHZ_DIAG=1):
//   lector: /kb/<kb>/<id> y /kb/<kb>/ (portada): a usuario1, de la KB y con la revisión encendida, la app (302 a
//   /_/editor/<kb>/…, lector.ts, paginaApp); a quien no es de la KB, la 404 de una KB que no existe, igual byte a byte;
//   /_/kb/query: my_kbs, capabilities, get (copia de trabajo, y de una revisión), list;
//   /_/kb/review: status, pending, in_force, policy, my_pending; /_/kb/<kb>/blobs/<sha> (GET con X-Mae-Web, GET de
//   enlace, HEAD); POST /_/ws/ticket y /ws (kb/join y kb/node_fetch).
// Lo que NO se cubre, y por qué (no se finge; medido el 22/12, el control positivo no tenía qué dar):
// - /kb/<kb>/tags, /kb/<kb>/tags/<t> y explorer.json: en una KB con la revisión encendida y nada en vigor, el sitio
//   da 404 también a usuario1 (las de etiquetas la llevan a la app, paginaApp; el explorador, no); sin una revisión en
//   vigor (que apruebe una persona, ver abajo) no hay control.
// - kb/query.floor_model: SEC no tiene plantas (no_map_type también para usuario1).
// - kb/review.events: sólo la dueña y la auditora la leen (role_forbidden también para usuario1), y la dueña aquí es la
//   identidad del demonio.
// - /kb/<kb>/site/<nombre>: es la página de un componente del operador, y montarEntornoServidor no
//   arranca el demonio con componentes (oidc-componentes.spec.ts usa otro montaje).
// - kb/query.get y kb/query.list de la vista PUBLICADA de SEC: darle a SEC una revisión en vigor pide
//   que apruebe una persona (clave de persona y grupo de quienes aprueban, oidc-revision.spec.ts), y
//   dora es aquí la forastera. Lo que el servidor decide de esa vista (respuestaPermitida) se prueba
//   en la última prueba, sobre KB_LECTOR (sin revisión: el demonio contesta la copia de trabajo).
// - kb/review.in_force y kb/review.my_pending: usuario1 recibe un result sin contenido de SEC (nada en vigor ni nada que
//   le espere); prueban la negativa a la forastera, no que no se le escape contenido.
// - POST /_/kb/<kb>/blobs (subir) y los actos de kb/review.*: escriben, no leen.
//
// Una respuesta sin marcas: ni el id de un nodo, ni su título, ni un trozo de su cuerpo, ni la etiqueta,
// ni los ids de la solicitud, la revisión o el adjunto, ni el grupo de la política, ni el texto del PDF
// (también dentro de los valores en base64: events y el estado de /ws). Un id que el demonio repite
// porque lo mandó la propia petición (un eco) se excusa solo si la misma petición sobre una KB que no
// existe también lo repite: un título o un trozo del cuerpo nunca se excusan. Donde se sabe la forma
// exacta de la negativa (el lector, el adjunto opaco), además la respuesta es idéntica, byte a byte, a la
// de una KB que no existe.
//
// Hecho que esta prueba fija: la pasarela recuerda 10 s que una KB es de solo lectura
// POR KB, no por persona (soloLecturaHasta, pasarela.ts): dentro de esos 10 s, quien no la puede leer
// pasa esa puerta y la contesta el demonio con su negativa (no es una fuga: la petición lleva su token).
// Por eso las pruebas de forasteras esperan a que caduque (la 403 propia, exacta) y una aparte mide el
// caso con la caché caliente (sin marcas, y sin result).
//
// Mutantes declarados que esta prueba tiene que matar (pruebas/mutar_mae_org.py, «autorización: …»; los
// de la pasada de unidad los mata además una prueba de unidad, y los demás cuentan con esta, que corre
// aparte con npm run test:navegador:oidc):
//  1. autorización: la copia de trabajo, sin mirar el solo lectura (soloLectura siempre sí): la forastera
//     recibiría la negativa del demonio y no la 403 propia (ruta «get de trabajo», «list de trabajo»).
//  2. autorización: la vista publicada, sin mirar lo que vuelve (respuestaPermitida): usuario1, de KB_LECTOR,
//     recibiría la copia de trabajo por la publicada (última prueba).
//  3. autorización: kb/query.get con parámetros de más, pasa (consultaPermitida): el texto vivo de una KB
//     escribible por HTTPS (última prueba).
//  4. autorización: el adjunto sin X-Mae-Web, con su negativa (opaque): el enlace y el HEAD de la
//     forastera dejarían de ser la 404 vacía de siempre.
//  5. autorización: el 403 de la puerta de grupo pasa con su cuerpo (la 404 única del lector): usuario3
//     dejaría de recibir la 404 idéntica a la de una KB que no existe.
// No hay mutante de «el token de otra persona»: no se deja escribir como un ancla de una línea que además
// mate una prueba de unidad.
// Con npm run test:navegador:oidc; una vez (Chromium): no depende del navegador.
import { createHash, randomBytes } from "node:crypto";
import {
  expect,
  test,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { WebSocket } from "ws";
import { GRUPO_APROBADORES, type Usuario } from "../../../desarrollo/authentik.ts";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
  vincular,
} from "../../../desarrollo/demonio-lector.ts";
import { REVISION_TEXT } from "../../../src/editor/textos-revision.ts";
import { SOLO_LECTURA_MS } from "../../../src/servicio/bff/pasarela.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { entrarComo } from "./flujos/sesion.ts";
import { abrirGrupo, conRegistroDeGrupos, vigilarGrupos } from "./grupos-plegados.ts";

test.skip(({ browserName }) => browserName !== "chromium", "no depende del navegador");
test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });
test.describe.configure({ mode: "default", timeout: 300_000 });

const T = REVISION_TEXT.en;
const ORIGEN = origenLector();
/** La KB reservada, y una que no existe (la referencia de lo que contesta el servidor a lo que no hay). */
const SEC = "sec-a-kb";
const MISSING = "sec-no-existe";
const NODE_1 = "sec-a-nodo-uno";
const NODE_2 = "sec-a-nodo-dos";
const TITLE_1 = "SEC-A Titulo reservado uno";
const TITLE_2 = "SEC-A Titulo reservado dos";
const BODY_1 = "SEC-A cuerpo reservado del primer nodo";
const BODY_2 = "SEC-A cuerpo reservado del segundo";
const REASON = "Ensayo de la autorización negativa.";
const TAG = "marcasecreta";
const PDF_TEXT = "ENSAYO SEC-A el PDF reservado";
const huella = () => `SHA256:${randomBytes(32).toString("base64").replace(/=+$/, "")}`;
/** La clave de usuario1 (autora y quien pide) y la de usuario3: las dos, miembros de SEC. */
const KEY_ANA = huella();
const KEY_CARLA = huella();
const PDF = Buffer.from(`%PDF-1.7\n% ${PDF_TEXT}\n1 0 obj << >> endobj\n%%EOF\n`, "utf8");
const PDF_SHA = createHash("sha256").update(PDF).digest("hex");

/** Lo que sale del montaje (la solicitud de revisión y su revisión), para las marcas. */
const ids = { request: "", revision: "" };
let entorno: EntornoServidor | undefined;

// El montaje (la revisión de SEC, su PDF, y SEC de solo lectura), aquí y no en una prueba: si una prueba
// falla, Playwright arranca otro proceso y el beforeAll otro entorno, y las de después se quedaban sin él
// («get de trabajo», 403 tras fallar la entrada de usuario3). Cada proceso se
// prepara solo (oidc-modo.test.ts: sin modo serie).
test.beforeAll(async ({ browser }) => {
  test.setTimeout(360_000);
  const pagina = (id: string, titulo: string, cuerpo: string, etiqueta: boolean) =>
    `:PROPERTIES:\n:ID: ${id}\n:END:\n#+title: ${titulo}\n${etiqueta ? `#+filetags: :${TAG}:\n` : ""}\n${cuerpo}\n`;
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    editoras: [KEY_ANA, KEY_CARLA],
    kbs: [
      {
        kb: SEC,
        papel: "editor",
        autor: KEY_ANA,
        portada: NODE_1,
        paginas: {
          [`${NODE_1}.org`]: pagina(
            NODE_1,
            TITLE_1,
            `${BODY_1}. Enlaza con [[id:${NODE_2}][la otra]].`,
            true,
          ),
          [`${NODE_2}.org`]: pagina(NODE_2, TITLE_2, `${BODY_2}.`, true),
        },
      },
    ],
  });
  const d = entorno.demonio;
  await vincular(d, await cuentaLector("usuario1"), KEY_ANA);
  await vincular(d, await cuentaLector("usuario3"), KEY_CARLA);
  // dora: la clave lectora de KB_LECTOR, que no es miembro de SEC.
  await vincular(d, await cuentaLector("dora"), d.lectora);
  await d.cli([
    "kb",
    "review",
    "set-policy",
    "--kb-id",
    SEC,
    "--json",
    JSON.stringify({
      review_enabled: true,
      approvers: [{ group: GRUPO_APROBADORES }],
      approval_requires_rendered_pdf: true,
      approval_record: "signed_pdf",
      in_force_on_approval: true,
      approval_requires_mfa: false,
      reason: REASON,
    }),
  ]);
  await montar(browser);
});
test.afterAll(async () => {
  if (entorno !== undefined)
    for (const u of ["usuario1", "usuario3", "dora"] as const)
      await desvincular(entorno.demonio, await cuentaLector(u)).catch(() => undefined);
  await entorno?.cerrar();
});

interface Person {
  name: Usuario;
  context: BrowserContext;
  page: Page;
}
interface Answer {
  status: number;
  body: string;
  length: string | null;
  location?: string | null;
}

async function personAt(browser: Browser, name: Usuario): Promise<Person> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await vigilarGrupos(context);
  const page = await context.newPage();
  await entrarComo(page, context, name, ORIGEN);
  return { name, context, page };
}
/** Una persona entra, hace `f` y su contexto se cierra. */
async function as<R>(browser: Browser, name: Usuario, f: (p: Person) => Promise<R>): Promise<R> {
  const p = await personAt(browser, name);
  try {
    return await f(p);
  } finally {
    await p.context.close();
  }
}

/** Como las pide la app: el Origin exacto, X-Mae-Web y Sec-Fetch-Site (las guardas de /_/*). */
const EDITOR_HEADERS = { "X-Mae-Web": "1", Origin: ORIGEN, "Sec-Fetch-Site": "same-origin" };
async function answer(r: APIResponse): Promise<Answer> {
  return {
    status: r.status(),
    body: (await r.body()).toString("utf8"),
    length: r.headers()["content-length"] ?? null,
    location: r.headers()["location"] ?? null,
  };
}
const get =
  (path: string, headers: Record<string, string> = {}) =>
  async (p: Person) =>
    answer(await p.context.request.get(`${ORIGEN}${path}`, { headers, maxRedirects: 0 }));
const rpc =
  (path: string, method: string, params: (kb: string) => Record<string, unknown>) =>
  async (p: Person, kb: string) =>
    answer(
      await p.context.request.post(`${ORIGEN}${path}`, {
        headers: EDITOR_HEADERS,
        data: { jsonrpc: "2.0", id: 1, method, params: params(kb) },
        maxRedirects: 0,
      }),
    );
const query = (method: string, params: (kb: string) => Record<string, unknown>) =>
  rpc("/_/kb/query", method, params);
const review = (method: string, params: (kb: string) => Record<string, unknown>) =>
  rpc("/_/kb/review", method, params);

/** /ws como lo hace la app: el ticket del servidor y la subida, y kb/join y kb/node_fetch de la KB. */
async function viaWs(p: Person, kb: string, node: string = NODE_1): Promise<Answer> {
  const t = await p.context.request.post(`${ORIGEN}/_/ws/ticket`, {
    headers: EDITOR_HEADERS,
    maxRedirects: 0,
  });
  // El ticket es un secreto de un solo uso: no sale de aquí, ni a un mensaje de error.
  if (t.status() !== 200) return { status: t.status(), body: await t.text(), length: null };
  const ticket = ((await t.json()) as { ticket: string }).ticket;
  const cookie = (await p.context.cookies(ORIGEN)).map((c) => `${c.name}=${c.value}`).join("; ");
  const socket = new WebSocket(
    `${ORIGEN.replace(/^https:/, "wss:")}/ws`,
    ["mae.v1", `mae.ticket.${ticket}`],
    { headers: { Origin: ORIGEN, Cookie: cookie }, rejectUnauthorized: false },
  );
  const answers: Record<string, unknown>[] = [];
  return new Promise<Answer>((done) => {
    let acabada = false;
    const waiting = new Map<number, (m: Record<string, unknown>) => void>();
    let next = 1;
    const finish = (status: number) => {
      if (acabada) return;
      acabada = true;
      clearTimeout(plazo);
      socket.terminate();
      done({ status, body: JSON.stringify(answers), length: null });
    };
    const plazo = setTimeout(() => {
      finish(504);
    }, 30_000);
    const call = (method: string, params: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((ok) => {
        const id = next++;
        waiting.set(id, ok);
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      });
    const conversation = async () => {
      let after: string | null = null;
      for (let i = 0; i < 50; i++) {
        const m = await call("kb/join", {
          kb_id: kb,
          paged: true,
          ...(after === null ? {} : { after }),
        });
        answers.push(m);
        const r = m["result"] as { next_after?: string | null } | undefined;
        if (!r?.next_after) break;
        after = r.next_after;
      }
      answers.push(await call("kb/node_fetch", { kb_id: kb, node_id: node }));
      finish(101);
    };
    socket.on("message", (data) => {
      const m = JSON.parse((data as Buffer).toString("utf8")) as Record<string, unknown>;
      const id = m["id"];
      if (typeof id === "number" && !("method" in m)) waiting.get(id)?.(m);
      else if (m["method"] === "session/hello") void conversation();
    });
    socket.on("unexpected-response", (_q, res) => {
      finish(res.statusCode ?? 0);
    });
    socket.on("error", () => {
      finish(0);
    });
    socket.on("close", () => {
      finish(0);
    });
  });
}

/** Cómo tiene que ser la respuesta a quien no puede leer la KB. */
type Mode =
  /** La 404 única del lector: idéntica a la de una KB que no existe (con el id de la KB cambiado). */
  | "same-404"
  /** El adjunto sin X-Mae-Web (enlace, HEAD): la 404 vacía, idéntica a la de una KB que no existe. */
  | "opaque-404"
  /** Un estado de error, o un JSON-RPC con error y sin result. */
  | "denied"
  /** La copia de trabajo: la 403 propia de la pasarela (la KB no es de solo lectura para quien pide). */
  | "work-403"
  /** Mis KB: no hay error, pero SEC no está entre las suyas (y a usuario3, la puerta de grupo). */
  | "own-kbs"
  /** /ws: ni el ticket (usuario3) ni kb/join ni kb/node_fetch dan algo. */
  | "ws";

interface Route {
  name: string;
  ask(p: Person, kb: string): Promise<Answer>;
  /** Lo que usuario1 recibe: su estado (200 por omisión; la subida a /ws es 101) y lo que tiene que contener. */
  status?: number;
  /** Si el control positivo es una redirección: adónde manda (a usuario1, a la app). */
  location?: () => string;
  expected: () => string[];
  mode: Mode;
}

const ROUTES: Route[] = [
  {
    name: "lector: un nodo",
    ask: (p, kb) => get(`/kb/${kb}/${NODE_1}`)(p),
    expected: () => [],
    status: 302,
    location: () => `/_/editor/${SEC}/nodo/${NODE_1}`,
    mode: "same-404",
  },
  {
    name: "lector: la portada",
    ask: (p, kb) => get(`/kb/${kb}/`)(p),
    expected: () => [],
    status: 302,
    location: () => `/_/editor/${SEC}/`,
    mode: "same-404",
  },
  {
    name: "query: my_kbs",
    ask: (p, kb) => query("kb/query.my_kbs", () => ({}))(p, kb),
    expected: () => [SEC],
    mode: "own-kbs",
  },
  {
    name: "query: capabilities",
    ask: query("kb/query.capabilities", (kb) => ({ kb_id: kb })),
    expected: () => ['"read_only":true'],
    mode: "denied",
  },
  {
    name: "query: get de trabajo",
    ask: query("kb/query.get", (kb) => ({ kb_id: kb, node_id: NODE_1 })),
    expected: () => [TITLE_1],
    mode: "work-403",
  },
  {
    name: "query: list de trabajo",
    ask: query("kb/query.list", (kb) => ({ kb_id: kb })),
    expected: () => [NODE_1, NODE_2],
    mode: "work-403",
  },
  {
    name: "query: get de una revisión",
    ask: query("kb/query.get", (kb) => ({ kb_id: kb, node_id: NODE_1, revision: ids.revision })),
    expected: () => [TITLE_1],
    mode: "denied",
  },
  {
    name: "review: status",
    ask: review("kb/review.status", (kb) => ({ kb_id: kb, node_id: NODE_1 })),
    expected: () => [NODE_1, ids.revision],
    mode: "denied",
  },
  {
    name: "review: pending",
    ask: review("kb/review.pending", (kb) => ({ kb_id: kb })),
    expected: () => [NODE_1, ids.request, ids.revision],
    mode: "denied",
  },
  {
    // Control débil: nada está en vigor. Ver la cabecera.
    name: "review: in_force",
    ask: review("kb/review.in_force", (kb) => ({ kb_id: kb })),
    expected: () => ['"result"'],
    mode: "denied",
  },
  {
    name: "review: policy",
    ask: review("kb/review.policy", (kb) => ({ kb_id: kb })),
    expected: () => ['"owner_kind":"daemon"'],
    mode: "denied",
  },
  {
    // Control débil: no espera nada de usuario1. Ver la cabecera. No es de una KB: no lleva kb_id.
    name: "review: my_pending",
    ask: (p, kb) => review("kb/review.my_pending", () => ({}))(p, kb),
    expected: () => ['"result"'],
    mode: "own-kbs",
  },
  {
    name: "blob: GET de la app (X-Mae-Web)",
    ask: (p, kb) => get(`/_/kb/${kb}/blobs/${PDF_SHA}`, { "X-Mae-Web": "1" })(p),
    expected: () => [PDF_TEXT],
    mode: "denied",
  },
  {
    name: "blob: GET de un enlace",
    ask: (p, kb) =>
      get(`/_/kb/${kb}/blobs/${PDF_SHA}`, {
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Dest": "document",
      })(p),
    expected: () => [PDF_TEXT],
    mode: "opaque-404",
  },
  {
    name: "blob: HEAD de un enlace",
    ask: async (p, kb) =>
      answer(
        await p.context.request.head(`${ORIGEN}/_/kb/${kb}/blobs/${PDF_SHA}`, {
          headers: { "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "document" },
          maxRedirects: 0,
        }),
      ),
    // Sin cuerpo: el control es el estado 200 y que el tamaño del PDF llegue.
    expected: () => [],
    mode: "opaque-404",
  },
  {
    name: "ws: ticket, kb/join y kb/node_fetch",
    ask: (p, kb) => viaWs(p, kb),
    status: 101,
    expected: () => [NODE_1],
    mode: "ws",
  },
];

/** Lo que tiene que faltar en lo que recibe quien no puede leer SEC. */
const marks = (): string[] => [
  NODE_1,
  NODE_2,
  TITLE_1,
  TITLE_2,
  BODY_1,
  BODY_2,
  REASON,
  TAG,
  PDF_TEXT,
  PDF_SHA,
  ids.request,
  ids.revision,
  GRUPO_APROBADORES,
];

/** El texto de una respuesta y el de sus valores en base64 (events, el estado de /ws): ahí también. */
function fullText(body: string): string {
  const parts = [body];
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      if (/^[A-Za-z0-9+/_-]{24,}={0,2}$/.test(v))
        parts.push(Buffer.from(v, "base64").toString("utf8"));
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === "object" && v !== null) Object.values(v).forEach(walk);
  };
  try {
    walk(JSON.parse(body));
  } catch {
    // No es JSON: el texto tal cual.
  }
  // Y lo mismo con lo que va escapado en una URL o en HTML.
  try {
    parts.push(decodeURIComponent(body));
  } catch {
    // Un % suelto: no es una URL.
  }
  parts.push(
    body
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&amp;", "&"),
  );
  return parts.join("\n");
}

/** El tipo de error de un JSON-RPC (error.data.kind), o null. */
function errorKind(a: Answer): string | null {
  try {
    const j = JSON.parse(a.body) as { error?: { data?: { kind?: unknown } } };
    const k = j.error?.data?.kind;
    return typeof k === "string" ? k : null;
  } catch {
    return null;
  }
}
/**
 * Una negativa de verdad: 403 o 404, o un JSON-RPC con error y sin result. Nunca 401 (la sesión se perdió), 408,
 * 429, 5xx ni 0 (sin respuesta): con ellos una persona sin sesión, o un servidor caído, pasaría por «negada».
 */
function isDenied(a: Answer): boolean {
  if (a.status === 403 || a.status === 404) return true;
  if (a.status !== 200) return false;
  try {
    const j = JSON.parse(a.body) as Record<string, unknown>;
    return "error" in j && !("result" in j);
  } catch {
    return false;
  }
}
/** /ws: ni la subida (el ticket, la puerta) ni lo que contestó el demonio a kb/join y kb/node_fetch. */
function isDeniedWs(a: Answer): boolean {
  // El ticket negado: 401 o 403 de la pasarela (no 0 ni 5xx: un socket roto no es una negativa).
  if (a.status !== 101) return a.status === 401 || a.status === 403;
  const m = JSON.parse(a.body) as Record<string, unknown>[];
  return m.length > 0 && m.every((x) => "error" in x && !("result" in x));
}

/** Lo que usuario1 recibió de cada ruta (el control positivo), por nombre. */
const positive = new Map<string, Answer>();

/** Lo que `quien` recibe en cada ruta: sin marcas, y con la forma de negativa de su modo. */
async function checkOutsider(p: Person, quien: string): Promise<void> {
  expect(positive.size, `${quien}: sin control positivo de usuario1 (¿corrió su prueba?)`).toBe(
    ROUTES.length,
  );
  for (const route of ROUTES) {
    const donde = `${quien} › ${route.name}`;
    expect(positive.has(route.name), `${donde}: sin control positivo`).toBe(true);
    const reference = await route.ask(p, MISSING);
    const got = await route.ask(p, SEC);
    const text = fullText(got.body);
    const echoed = fullText(reference.body);
    const extra = route.mode === "own-kbs" ? [SEC] : [];
    for (const m of [...marks(), ...extra])
      if (!echoed.includes(m)) expect(text, `${donde}: lleva «${m}»`).not.toContain(m);
    switch (route.mode) {
      case "same-404":
      case "opaque-404":
        expect(got.status, donde).toBe(404);
        // El tamaño solo donde no hay cuerpo que cambie con el id de la KB (el adjunto): el de la 404 del
        // lector crece con el id.
        expect(
          [
            reference.status,
            reference.body.replaceAll(MISSING, SEC),
            route.mode === "opaque-404" ? reference.length : null,
          ],
          `${donde}: distinta de la de una KB que no existe`,
        ).toEqual([got.status, got.body, route.mode === "opaque-404" ? got.length : null]);
        break;
      case "denied":
        expect(isDenied(got), `${donde}: no es una negativa (${String(got.status)})`).toBe(true);
        // Y la misma que para una KB que no existe: que no se sepa que SEC existe (estado y tipo de error).
        expect(
          [got.status, errorKind(got)],
          `${donde}: distinta de la de una KB que no existe`,
        ).toEqual([reference.status, errorKind(reference)]);
        break;
      case "work-403":
        expect(got.status, donde).toBe(403);
        break;
      case "own-kbs":
        // Quien pasa la puerta de grupo recibe las suyas; usuario3, la negativa de la puerta.
        if (p.name === "usuario3") expect(isDenied(got), donde).toBe(true);
        else expect(got.status, donde).toBe(200);
        break;
      case "ws":
        expect(isDeniedWs(got), `${donde}: /ws dio algo (${String(got.status)})`).toBe(true);
        break;
    }
  }
}

/** «Done: <acción> <lo que sea>.» o cualquier texto que case con f(…, x) para cualquier x. */
const conCualquiera = (f: (accion: string, x: string) => string, accion: string): RegExp => {
  const marca = "\u0000";
  const [antes = "", despues = ""] = f(accion, marca).split(marca);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${esc(antes)}.+${esc(despues)}$`);
};

/** El montaje: usuario1 pide la revisión de SEC y adjunta su PDF; después SEC pasa a solo lectura. */
async function montar(browser: Browser): Promise<void> {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  await as(browser, "usuario1", async (usuario1) => {
    const page = usuario1.page;
    // Lo mismo que oidc-revision.spec.ts, hasta el PDF de la revisión: lo que SEC tiene que tener para que
    // haya solicitud, revisión y adjunto que no deba ver quien no es de SEC.
    await page.goto(`${ORIGEN}/_/editor/${SEC}/nodo/${NODE_1}`);
    await abrirGrupo(page, "propiedades-pagina");
    const fila = page.locator("#fila-revision");
    await conRegistroDeGrupos(page, "pedir la revisión", () =>
      fila.getByRole("button", { name: T.request.button }).click({ timeout: 60_000 }),
    );
    await page.locator("#motivo-pedir-revision").fill("Ensayo de la autorización negativa.");
    await page.locator("#enviar-pedir-revision").click();
    await expect(fila.getByRole("status")).toHaveText(T.request.sent, { timeout: 30_000 });
    await page.goto(`${ORIGEN}/_/editor/${SEC}/revisiones`);
    await expect(page.locator("article[data-solicitud]")).toHaveCount(1, { timeout: 30_000 });
    const AA = T.page.attachmentActions;
    await page.getByRole("button", { name: conCualquiera(T.page.on, AA.pdf_revision) }).click();
    await page
      .getByLabel(T.page.attachmentKinds.rendered_pdf, { exact: true })
      .setInputFiles({ name: "revision.pdf", mimeType: "application/pdf", buffer: PDF });
    await page
      .getByRole("button", { name: conCualquiera(T.page.confirm, AA.pdf_revision) })
      .click();
    await expect(page.locator("#revision-estado")).toHaveText(
      conCualquiera((a, x) => T.page.done(`${a} ${x}`), AA.pdf_revision),
      { timeout: 30_000 },
    );
    // Los ids de la solicitud y de la revisión, por la misma ruta que usa la app.
    const pendientes = await usuario1.context.request.post(`${ORIGEN}/_/kb/review`, {
      headers: EDITOR_HEADERS,
      data: { jsonrpc: "2.0", id: 1, method: "kb/review.pending", params: { kb_id: SEC } },
    });
    const lista = (
      (await pendientes.json()) as {
        result: { requests: { request_id: string; revisions: { revision_id: string }[] }[] };
      }
    ).result.requests;
    expect(lista).toHaveLength(1);
    ids.request = lista[0]?.request_id ?? "";
    ids.revision = lista[0]?.revisions[0]?.revision_id ?? "";
    expect(ids.request).not.toBe("");
    expect(ids.revision).not.toBe("");
  });
  // De solo lectura, como una réplica: la copia de trabajo se lee por HTTPS (la pasarela
  // lo comprueba con el demonio) y es lo que hay que proteger.
  await entorno.demonio.cli(["kb", "set-writers", "--kb-id", SEC, "--none"]);
}

test("montaje (en el beforeAll): la solicitud y la revisión de SEC tienen sus ids (que SEC es de solo lectura lo dice el control positivo)", () => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  expect(ids.request).not.toBe("");
  expect(ids.revision).not.toBe("");
});

test("control positivo: usuario1, la lectora de SEC, recibe lo suyo por cada ruta", async ({
  browser,
}) => {
  expect(ids.revision, "el montaje no corrió").not.toBe("");
  await as(browser, "usuario1", async (usuario1) => {
    // AUTHZ_DIAG=1 (sólo para afinar la prueba, nunca en una puerta): lo que recibe usuario1 de cada ruta, a la evidencia.
    if (process.env["AUTHZ_DIAG"] === "1") {
      const filas: string[] = [];
      for (const route of ROUTES) {
        const g = await route.ask(usuario1, SEC);
        const text = fullText(g.body);
        filas.push(
          JSON.stringify({
            ruta: route.name,
            estado: g.status,
            largo: g.body.length,
            marcas: route.expected().filter((m) => text.includes(m)).length,
            a: g.location ?? null,
            de: route.expected().length,
            inicio: g.body.slice(0, 160),
          }),
        );
      }
      console.log("AUTHZ_DIAG\n" + filas.join("\n"));
      return;
    }
    for (const route of ROUTES) {
      const got = await route.ask(usuario1, SEC);
      const text = fullText(got.body);
      expect(got.status, `usuario1 › ${route.name}: estado`).toBe(route.status ?? 200);
      if (route.location)
        expect(got.location, `usuario1 › ${route.name}: adónde`).toBe(route.location());
      for (const m of route.expected()) expect(text, `usuario1 › ${route.name}`).toContain(m);
      positive.set(route.name, got);
    }
    // El HEAD no lleva cuerpo: su control es que llegue el tamaño del PDF.
    expect(positive.get("blob: HEAD de un enlace")?.length).toBe(String(PDF.length));
  });
  expect(positive.size).toBe(ROUTES.length);
});

test("dora, miembro de otra KB solamente y del grupo del demonio: nada de SEC por ninguna ruta", async ({
  browser,
}) => {
  // Que caduque lo que la pasarela recordó de usuario1 (soloLecturaHasta, por KB): la 403 propia, exacta.
  await new Promise((ok) => setTimeout(ok, SOLO_LECTURA_MS + 1000));
  await as(browser, "dora", async (dora) => {
    // Que el montaje es el que se dice: dora tiene sesión y es miembro de KB_LECTOR (si no, esta prueba sería la de
    // «sin clave» otra vez).
    const suyas = await ROUTES.find((r) => r.name === "query: my_kbs")?.ask(dora, SEC);
    expect(suyas?.status, "dora: my_kbs").toBe(200);
    expect(suyas?.body, "dora: miembro de KB_LECTOR").toContain(`"kb_id":"${KB_LECTOR}"`);
    await checkOutsider(dora, "dora (miembro de KB_LECTOR)");
  });
});

test("dora sin clave vinculada, dentro del grupo y de ninguna KB: nada de SEC por ninguna ruta", async ({
  browser,
}) => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  await desvincular(entorno.demonio, await cuentaLector("dora"));
  await as(browser, "dora", (dora) => checkOutsider(dora, "dora (sin clave)"));
});

test("usuario3, con la clave de un miembro de SEC pero fuera del grupo del demonio: nada, ni el ticket", async ({
  browser,
}) => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  // Que la clave de usuario3 SÍ es miembro de SEC (si no, la negaría la pertenencia, no la puerta de grupo).
  const miembros = await entorno.demonio.cli(["kb", "member", "list", "--kb-id", SEC]);
  expect(miembros, "la clave de usuario3, miembro de SEC").toContain(KEY_CARLA);
  await as(browser, "usuario3", (usuario3) =>
    checkOutsider(usuario3, "usuario3 (fuera del grupo)"),
  );
});

test("con la KB recién leída por quien puede, quien no puede sigue sin ver nada (la caché de solo lectura es por KB)", async ({
  browser,
}) => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  await vincular(entorno.demonio, await cuentaLector("dora"), entorno.demonio.lectora);
  const work = [
    ROUTES.find((r) => r.name === "query: get de trabajo"),
    ROUTES.find((r) => r.name === "query: list de trabajo"),
  ];
  await as(browser, "usuario1", async (usuario1) => {
    await as(browser, "dora", async (dora) => {
      for (const route of work) {
        if (route === undefined) throw new Error("falta la ruta de trabajo");
        // usuario1 la lee (la pasarela recuerda que SEC es de solo lectura) y dora la pide al instante.
        const buena = await route.ask(usuario1, SEC);
        expect(buena.status, route.name).toBe(200);
        for (const m of route.expected()) expect(buena.body, route.name).toContain(m);
        const mala = await route.ask(dora, SEC);
        const text = fullText(mala.body);
        for (const m of marks())
          expect(text, `dora tras usuario1 › ${route.name}: lleva «${m}»`).not.toContain(m);
        expect(isDenied(mala), `dora tras usuario1 › ${route.name}: ${String(mala.status)}`).toBe(
          true,
        );
        // Con la caché caliente, la pasarela deja pasar y niega el demonio: su JSON-RPC con su tipo de error, no la
        // 403 propia de la pasarela.
        expect(
          [mala.status, errorKind(mala) !== null],
          `dora tras usuario1 › ${route.name}: la negativa del demonio`,
        ).toEqual([200, true]);
      }
    });
  });
});

test("KB_LECTOR, sin revisión: ni la publicada ni el texto vivo por HTTPS dan su copia de trabajo", async ({
  browser,
}) => {
  const { portada } = PAGINAS_LECTOR;
  await as(browser, "usuario1", async (usuario1) => {
    // El control: usuario1, miembro de KB_LECTOR, lee la portada por /ws; lo que sigue es lo que NO llega por HTTPS.
    const control = await viaWs(usuario1, KB_LECTOR, portada.id);
    expect(control.status).toBe(101);
    expect(fullText(control.body)).toContain(portada.id);
    const q = (method: string, params: Record<string, unknown>) =>
      query(method, () => params)(usuario1, KB_LECTOR);
    const intentos: [string, Answer][] = [
      // La vista publicada de una KB sin revisión: el demonio contesta la copia de trabajo (respuestaPermitida).
      [
        "get publicada",
        await q("kb/query.get", { kb_id: KB_LECTOR, node_id: portada.id, view: "published" }),
      ],
      ["list publicada", await q("kb/query.list", { kb_id: KB_LECTOR, view: "published" })],
      // El texto vivo con un parámetro de más (consultaPermitida), y la copia de trabajo de una KB que usuario1 puede escribir.
      [
        "get con un parámetro de más",
        await q("kb/query.get", { kb_id: KB_LECTOR, node_id: portada.id, extra: 1 }),
      ],
      [
        "get de trabajo, KB escribible",
        await q("kb/query.get", { kb_id: KB_LECTOR, node_id: portada.id }),
      ],
      ["list de trabajo, KB escribible", await q("kb/query.list", { kb_id: KB_LECTOR })],
    ];
    // La negativa exacta de cada puerta de la pasarela (pasarela.ts): la vista publicada, 502 cuando lo que vuelve del
    // demonio no es una vista publicada (respuestaPermitida); un parámetro de más, 403 (consultaPermitida); la copia de
    // trabajo de una KB que no es de solo lectura, 403 (soloLectura). Ni otro código ni un 5xx cualquiera.
    const esperado: Record<string, number> = {
      "get publicada": 502,
      "list publicada": 502,
      "get con un parámetro de más": 403,
      "get de trabajo, KB escribible": 403,
      "list de trabajo, KB escribible": 403,
    };
    for (const [nombre, got] of intentos) {
      const text = fullText(got.body);
      expect(text, nombre).not.toContain(portada.titulo);
      expect(text, nombre).not.toContain(PAGINAS_LECTOR.otra.titulo);
      expect(got.status, `${nombre}: la negativa de su puerta`).toBe(esperado[nombre]);
    }
  });
});
