// SPDX-License-Identifier: GPL-3.0-or-later
// La medida del almacén de lectura: cuánto tarda el
// cuerpo nuevo de una página en estar en el almacén tras una edición aceptada, sondeando
// =kb/query.list=, y cuánto cuesta el sondeo al demonio. Solo contra el demonio de usar y tirar
// (datos en memoria): se niega a correr si no es ese, antes de escribir nada.
//
//   scripts/entorno.sh pruebas node desarrollo/medir-lector.ts
//
// Qué hace, en orden:
//   1. editor-a comparte una KB sintética de MAE_WEB_MEDIDA_NODOS nodos (1000): cuerpos org cortos
//      (encabezados, párrafos, listas, marcado) con dos o tres enlaces id: a otros nodos; el
//      lector entra como =viewer=.
//   2. Coste del sondeo: MAE_WEB_MEDIDA_LISTAS (20) veces la lista entera (=kb/query.list=, todas
//      las páginas, como el almacén), medida en el cliente, sin nada más hablando con el demonio.
//      Y lo que cuesta recomponer un nodo, por partes: 50 =kb/query.get= con 50 ms entre ellos,
//      50 seguidos (cada uno sale al llegar la respuesta del anterior, como en el almacén) y
//      componer cada cuerpo con mae-org en este proceso.
//   3. La CPU del demonio sin nadie sondeando (referencia, unos 20 s): la del proceso mae-daemon
//      (/proc, de punta a punta de la ventana) y muestras de =docker stats --no-stream= (el
//      contenedor entero, con la comprobación de salud de compose cada 2 s).
//   4. Arranca el almacén de verdad (=node desarrollo/lector.ts=, un proceso aparte) sobre esa
//      KB, con MAE_WEB_SONDEO_MS (1000) entre pasadas, y espera a que componga todo. En reposo,
//      unos 30 s: la CPU del demonio (igual que en 3), la del proceso del almacén y el ciclo del
//      sondeo (cada cuánto cambia =ultimaPasada= de estado.json).
//   5. Latencia del cuerpo: MAE_WEB_MEDIDA_EDICIONES (100) ediciones de una en una, cada una a un
//      nodo al azar (una medida de latencia, no de carga). Cada edición añade al cuerpo una marca
//      única. Dos relojes, desde que se envía el =kb/node_update= y desde que llega su respuesta
//      (la edición aceptada), hasta que la página del nodo en el almacén lleva la marca. Se mira
//      el fichero cada 10 ms: hasta 10 ms de más.
//      La pausa entre ediciones no puede ir atada al ciclo del almacén: cada una empieza cuando se
//      ve la página anterior, justo después de una pasada, y una pausa más corta que el ciclo
//      haría caer todas las ediciones antes de la lista siguiente (latencias bajas de más). Es
//      200 ms más un tiempo al azar uniforme entre 0 y tres ciclos (el p50 medido en 4): módulo
//      el ciclo, la edición cae en cualquier punto de él con la misma probabilidad.
//   6. Latencia de un cambio de título: MAE_WEB_MEDIDA_TITULOS (5; 0 para no medirla) cambios de
//      título, con la misma pausa, hasta que indice.json lo dice (se mira cada 20 ms). Un título
//      cambia el mapa de enlaces: el almacén recompone todas las páginas (src/lector/almacen.ts).
// Además: la carga media de la máquina (al empezar, al acabar y la de 1 min en cada edición) y la
// versión del demonio (MAE_COMMIT de desarrollo/fijado.env y =mae-daemon --version=).
// Al final, también con SIGINT, SIGTERM o SIGHUP, para el almacén y quita su directorio; imprime un
// resumen y deja las muestras en .cache/medidas/lector-<fecha>.json (las del cuerpo, antes de 6).
// Si muere con SIGKILL, el almacén sale solo (se le cierra la entrada) y la medida siguiente quita
// el directorio que quedó. También guarda en qué punto del ciclo cayó cada edición, para comprobar
// que caen repartidas: los ms desde que acabó la última pasada, leídos tras el acuse (con una
// pasada en marcha, más que un ciclo). Los percentiles son de rango más cercano: con 100
// muestras, p95 es la 95.ª de menor a mayor y p99 la 99.ª (la segunda mayor); con 20, p95 es la
// 19.ª y p99 la mayor.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, loadavg } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import * as Y from "yjs";
import type { ConexionDemonio } from "../src/demonio/conexion.ts";
import {
  aplicarBase64,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
  comprobarSembrados,
} from "../src/demonio/kb.ts";
import { listarKb, POR_PAGINA } from "../src/demonio/lista-kb.ts";
import { ficheroDePagina } from "../src/lector/destino-ficheros.ts";
import { cargarMaeOrgNode } from "../src/lector/mae-org-node.ts";
import { componer } from "../src/mae-org/componer.ts";
import { mapaDeEnlaces } from "../src/mae-org/enlaces.ts";
import { abrirComo, DIR_PUBLICO, huellaEditor, puertoDemonio, RAIZ } from "./entorno.ts";
import { cpuProceso, nombreProceso } from "./proc.ts";

const ejecutar = promisify(execFile);

function entero(nombre: string, omision: number, minimo: number): number {
  const v = Number(process.env[nombre] ?? String(omision));
  if (!Number.isInteger(v) || v < minimo) {
    console.error(`${nombre} tiene que ser un entero de ${String(minimo)} o más`);
    process.exit(2);
  }
  return v;
}

if (process.env["MAE_WEB_DEMONIO_EFIMERO"] !== "1") {
  console.error(
    "solo contra el demonio de usar y tirar: scripts/entorno.sh pruebas node desarrollo/medir-lector.ts",
  );
  process.exit(2);
}
const NODOS = entero("MAE_WEB_MEDIDA_NODOS", 1000, 10);
const LISTAS = entero("MAE_WEB_MEDIDA_LISTAS", 20, 1);
const EDICIONES = entero("MAE_WEB_MEDIDA_EDICIONES", 100, 1);
const TITULOS = entero("MAE_WEB_MEDIDA_TITULOS", 5, 0);
const GETS = 50;
const SONDEO = entero("MAE_WEB_SONDEO_MS", 1000, 100);
/** Hasta cuándo se espera una página o un título antes de darlos por perdidos: un cambio de
 * título recompone todo, unos 50 ms por nodo hoy; con holgura. */
const PLAZO_MS = 120_000 + NODOS * 150;
/** Lo que se espera a la primera pasada: el arranque y el mismo coste por nodo. */
const PLAZO_PRIMERA_MS = PLAZO_MS;

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ahora = () => performance.now();

/** Generador mulberry32 (determinista: la misma KB cada vez). */
function generador(semilla: number): () => number {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PALABRAS = [
  "jardín",
  "río",
  "montaña",
  "libro",
  "ventana",
  "camino",
  "mesa",
  "luz",
  "piedra",
  "nube",
  "árbol",
  "mar",
  "viento",
  "copia",
  "año",
];

const idDe = (i: number) => `m${String(i).padStart(4, "0")}`;
const tituloDe = (i: number) => `Nota ${String(i)}`;

/** Un cuerpo org corto y realista, con dos o tres enlaces a otros nodos. */
function cuerpoDe(i: number): string {
  const azar = generador(i);
  const frase = (n: number) =>
    Array.from({ length: n }, () => PALABRAS[Math.floor(azar() * PALABRAS.length)]).join(" ");
  const otro = () => {
    let j = 1 + Math.floor(azar() * NODOS);
    if (j === i) j = (j % NODOS) + 1;
    return j;
  };
  const a = otro();
  const b = otro();
  const lineas = [
    `#+title: ${tituloDe(i)}`,
    "",
    "* Resumen",
    `${frase(12)}. Ver [[id:${idDe(a)}][${tituloDe(a)}]].`,
    "",
    "* Detalle",
    `- ${frase(5)}`,
    `- ${frase(4)}, según [[id:${idDe(b)}]]`,
    `- *${frase(2)}* y /${frase(2)}/`,
    "",
    frase(20) + ".",
  ];
  if (azar() < 0.5) {
    const c = otro();
    lineas.push("", "** Relacionado", `Más en [[id:${idDe(c)}][la nota ${String(c)}]].`);
  }
  return `${lineas.join("\n")}\n`;
}

/** Percentil de rango más cercano (q en (0, 1]). */
function percentil(ordenadas: readonly number[], q: number): number {
  const i = Math.max(0, Math.ceil(q * ordenadas.length) - 1);
  return ordenadas[i] ?? Number.NaN;
}

function resumir(muestras: readonly number[]) {
  const o = [...muestras].sort((x, y) => x - y);
  const media = o.reduce((s, x) => s + x, 0) / Math.max(1, o.length);
  return {
    n: o.length,
    min: o[0] ?? Number.NaN,
    p50: percentil(o, 0.5),
    p95: percentil(o, 0.95),
    p99: percentil(o, 0.99),
    max: o[o.length - 1] ?? Number.NaN,
    media,
  };
}

const ms = (x: number) => `${x.toFixed(0)} ms`;
const linea = (r: ReturnType<typeof resumir>) =>
  `n ${String(r.n)}: min ${ms(r.min)}, p50 ${ms(r.p50)}, p95 ${ms(r.p95)}, p99 ${ms(r.p99)}, max ${ms(r.max)}, media ${ms(r.media)}`;

/** El contenedor del demonio de usar y tirar (el directorio de su clave pública dice cuál es). */
async function contenedorDemonio(): Promise<string> {
  const id = basename(dirname(DIR_PUBLICO));
  if (!/^[0-9a-f]{8}$/.test(id)) throw new Error(`no es el directorio de un demonio de pruebas`);
  const { stdout } = await ejecutar("docker", [
    "ps",
    "--filter",
    `name=-pruebas-${id}-`,
    "--format",
    "{{.Names}}",
  ]);
  const nombres = stdout.split("\n").filter((n) => n !== "");
  if (nombres.length !== 1) throw new Error(`no hay un solo contenedor del demonio: ${stdout}`);
  const nombre = nombres[0] as string;
  // Y es al que hablan las conexiones: su puerto publicado es el de MAE_WEB_PUERTO_DEMONIO.
  const puertos = (await ejecutar("docker", ["port", nombre, "9473"])).stdout;
  if (!puertos.split("\n").includes(`127.0.0.1:${String(puertoDemonio())}`)) {
    throw new Error(`el contenedor ${nombre} no publica el puerto ${String(puertoDemonio())}`);
  }
  return nombre;
}

/** Unas muestras de CPU del contenedor (docker stats --no-stream; cada una mide alrededor de 1 s). */
async function cpuContenedor(nombre: string, veces: number, pausa: number): Promise<number[]> {
  const cpu: number[] = [];
  for (let k = 0; k < veces; k++) {
    const { stdout } = await ejecutar("docker", [
      "stats",
      "--no-stream",
      "--format",
      "{{.CPUPerc}}",
      nombre,
    ]);
    cpu.push(Number.parseFloat(stdout.trim().replace("%", "")));
    if (k < veces - 1) await dormir(pausa);
  }
  return cpu;
}

/** El pid (en local) del proceso principal del contenedor: mae-daemon (arrancar.sh hace exec). */
async function pidDe(contenedor: string): Promise<number> {
  const { stdout } = await ejecutar("docker", ["inspect", "-f", "{{.State.Pid}}", contenedor]);
  const pid = Number(stdout.trim());
  const nombre = nombreProceso(pid);
  if (nombre === undefined) throw new Error(`el pid ${String(pid)} ya no está: el demonio salió`);
  if (nombre !== "mae-daemon") throw new Error(`el pid ${String(pid)} es ${nombre}, no mae-daemon`);
  return pid;
}

/** Si un proceso vive (EPERM: vive, de otro usuario). */
function vive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** La CPU (desarrollo/proc.ts) de un proceso que tiene que vivir toda la ventana que se mide: si
 * salió a media medida (el demonio que se cae, el almacén que muere), la medida no vale y se dice. */
function cpuDeVivo(pid: number, tic: number, quien: string): number {
  const s = cpuProceso(pid, tic);
  if (s === undefined) throw new Error(`${quien} (pid ${String(pid)}) salió a media medida`);
  return s;
}

/** Espera a que `listo()` dé verdadero, mirando cada `cada` ms; da el instante en que lo vio. */
async function esperar(listo: () => boolean, cada: number, plazo: number): Promise<number> {
  const limite = ahora() + plazo;
  for (;;) {
    if (listo()) return ahora();
    if (ahora() > limite) throw new Error("no llegó a tiempo");
    await dormir(cada);
  }
}

function leer(ruta: string): string {
  try {
    return readFileSync(ruta, "utf8");
  } catch {
    return "";
  }
}

const kb = `medida-${randomBytes(4).toString("hex")}`;
/** El directorio del almacén: se crea después de comprobar el demonio. */
let dir: string | undefined;
const PID = "medidor.pid";
const conexiones: ConexionDemonio[] = [];
let almacen: ReturnType<typeof spawn> | undefined;

async function medir() {
  const cargaAntes = loadavg();
  // Antes de escribir nada: que el demonio sea el de usar y tirar de esta ejecución (su contenedor,
  // con su puerto) y qué versión es.
  const contenedor = await contenedorDemonio();
  const pidDemonio = await pidDe(contenedor);
  const fijado = /^MAE_COMMIT=([0-9a-f]{40})$/m.exec(
    readFileSync(join(RAIZ, "desarrollo", "fijado.env"), "utf8"),
  )?.[1];
  if (fijado === undefined) throw new Error("desarrollo/fijado.env sin MAE_COMMIT");
  // Lo que dejó una medida que murió sin limpiar (con SIGKILL): se quita si su medidor ya no vive;
  // si no se sabe de quién es, se dice.
  for (const f of readdirSync(join(RAIZ, ".cache"))) {
    if (!f.startsWith("medida-lector-")) continue;
    const viejo = join(RAIZ, ".cache", f);
    const pid = Number(leer(join(viejo, PID)));
    if (!Number.isInteger(pid) || pid <= 0) {
      console.error(`aviso: ${viejo} es de una medida que no dejó su pid; no se toca`);
    } else if (!vive(pid)) {
      rmSync(viejo, { recursive: true, force: true });
      console.error(`quitado ${viejo}, de una medida cortada (pid ${String(pid)})`);
    }
  }
  const versionDemonio = (
    await ejecutar("docker", ["exec", contenedor, "mae-daemon", "--version"])
  ).stdout.trim();
  // Su base puede no existir aún (un árbol recién sacado, sin .cache): mkdtemp no la crea.
  mkdirSync(join(RAIZ, ".cache"), { recursive: true });
  dir = mkdtempSync(join(RAIZ, ".cache", "medida-lector-"));
  writeFileSync(join(dir, PID), String(process.pid));
  const dirAlmacen = dir;
  const a = await abrirComo("editor-a");
  conexiones.push(a);
  const lector = await abrirComo("lector");
  conexiones.push(lector);
  const idCliente = idClienteKb(huellaEditor("editor-a"), 0n);

  // 1. La KB.
  const nodos = Array.from({ length: NODOS }, (_, k) => ({
    id: idDe(k + 1),
    titulo: tituloDe(k + 1),
    cuerpo: cuerpoDe(k + 1),
    creado: "0",
  }));
  const bytesCuerpos = nodos.reduce((s, n) => s + Buffer.byteLength(n.cuerpo), 0);
  let t = ahora();
  const compartida = await a.pedir("kb/share", {
    kb_id: kb,
    name: kb,
    creator: "editor-a",
    collection_state: estadoBase64(docColeccion(kb, "editor-a", nodos, idCliente)),
    nodes: nodos.map((n) => ({ id: n.id, state: estadoBase64(docNodo(n, idCliente)) })),
  });
  const msCompartir = ahora() - t;
  // Fuera de lo medido: que kb/share dejó cada nodo (si no, la medida es de otra cosa).
  await comprobarSembrados(
    (m, p) => a.pedir(m, p),
    kb,
    nodos.map((n) => n.id),
    compartida,
  );
  await a.pedir("kb/add_member", {
    kb_id: kb,
    member: huellaEditor("lector"),
    role: "viewer",
    label: "lector",
  });

  // 2. El coste de la lista entera, solo.
  let paginas = 0;
  const pedirContando = (m: string, p: Record<string, unknown>) => {
    paginas++;
    return lector.pedir(m, p);
  };
  const listas: number[] = [];
  for (let k = 0; k < LISTAS; k++) {
    paginas = 0;
    t = ahora();
    const lista = await listarKb(pedirContando, kb);
    listas.push(ahora() - t);
    if (lista.length !== NODOS) throw new Error(`la lista dio ${String(lista.length)} nodos`);
    await dormir(200);
  }
  const paginasPorLista = paginas;

  // 2b. Lo que cuesta recomponer un nodo, por partes: traerlo (kb/query.get) y componerlo.
  const azarGet = generador(0x67_6574);
  const gets: number[] = [];
  for (let k = 0; k < GETS; k++) {
    const id = idDe(1 + Math.floor(azarGet() * NODOS));
    t = ahora();
    await lector.pedir("kb/query.get", { kb_id: kb, node_id: id });
    gets.push(ahora() - t);
    await dormir(50);
  }
  const maeOrg = await cargarMaeOrgNode();
  const enlaces = mapaDeEnlaces(nodos.map((n) => ({ id: n.id, titulo: n.titulo })));
  const composiciones: number[] = [];
  for (const n of nodos) {
    t = ahora();
    componer(maeOrg, { texto: n.cuerpo, enlaces });
    composiciones.push(ahora() - t);
  }

  // 2c. Peticiones seguidas: cada una sale al llegar la respuesta de la anterior.
  const getsSeguidos: number[] = [];
  for (let k = 0; k < GETS; k++) {
    const id = idDe(1 + Math.floor(azarGet() * NODOS));
    t = ahora();
    await lector.pedir("kb/query.get", { kb_id: kb, node_id: id });
    getsSeguidos.push(ahora() - t);
  }

  // 3. El demonio sin nadie sondeando (referencia).
  const tic = Number((await ejecutar("getconf", ["CLK_TCK"])).stdout.trim());
  let c0 = cpuDeVivo(pidDemonio, tic, "el demonio");
  let w0 = ahora();
  const cpuSinAlmacen = await cpuContenedor(contenedor, 6, 2000);
  const demonioSinAlmacen =
    (cpuDeVivo(pidDemonio, tic, "el demonio") - c0) / ((ahora() - w0) / 1000);

  // 4. El almacén de verdad.
  t = ahora();
  let primeraPasada = Number.NaN;
  const proceso = spawn(process.execPath, [join(RAIZ, "desarrollo", "lector.ts")], {
    cwd: RAIZ,
    env: {
      ...process.env,
      MAE_WEB_KB_DEMO: kb,
      MAE_WEB_DIR_LECTOR: dirAlmacen,
      MAE_WEB_SONDEO_MS: String(SONDEO),
      // Sale cuando se cierra su entrada: si este proceso muere, aunque sea con SIGKILL, el
      // almacén no se queda huérfano.
      MAE_WEB_LECTOR_ATADO: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  almacen = proceso;
  const registro: string[] = [];
  const errores: string[] = [];
  createInterface({ input: proceso.stdout }).on("line", (l) => {
    registro.push(l);
    if (Number.isNaN(primeraPasada) && l.includes(`compuestas ${String(NODOS)},`)) {
      primeraPasada = ahora() - t;
    }
  });
  createInterface({ input: proceso.stderr }).on("line", (l) => errores.push(l));
  const estado = join(dirAlmacen, "estado.json");
  const indice = join(dirAlmacen, "indice.json");
  await esperar(
    () => {
      const e = leer(estado);
      return e !== "" && (JSON.parse(e) as { nodos: number }).nodos === NODOS;
    },
    50,
    PLAZO_PRIMERA_MS,
  );
  const entradas = JSON.parse(leer(indice)) as { estado: string }[];
  const noAlDia = entradas.filter((e) => e.estado !== "al-dia").length;
  if (noAlDia > 0) throw new Error(`${String(noAlDia)} nodos no quedaron al día`);
  const pid = proceso.pid;
  if (pid === undefined) throw new Error("el almacén no arrancó");

  // 4. En reposo, con el sondeo: CPU del demonio y del almacén, y el ciclo de las pasadas.
  await dormir(3000);
  const pasadas: string[] = [];
  const mirando = { si: true };
  const mirarPasadas = (async () => {
    while (mirando.si) {
      const e = leer(estado);
      if (e !== "") {
        const u = (JSON.parse(e) as { ultimaPasada: string }).ultimaPasada;
        if (pasadas[pasadas.length - 1] !== u) pasadas.push(u);
      }
      await dormir(50);
    }
  })();
  const cpu0 = cpuDeVivo(pid, tic, "el almacén");
  c0 = cpuDeVivo(pidDemonio, tic, "el demonio");
  w0 = ahora();
  const cpuConAlmacen = await cpuContenedor(contenedor, 10, 2000);
  const segundosReposo = (ahora() - w0) / 1000;
  const cpuAlmacen = (cpuDeVivo(pid, tic, "el almacén") - cpu0) / segundosReposo;
  const demonioConAlmacen = (cpuDeVivo(pidDemonio, tic, "el demonio") - c0) / segundosReposo;
  mirando.si = false;
  await mirarPasadas;
  const ciclos = pasadas
    .slice(1)
    .map((u, k) => Date.parse(u) - Date.parse(pasadas[k] as string))
    .slice(1); // la primera diferencia puede empezar a medio ciclo

  // 5. Latencia del cuerpo.
  const azar = generador(0x6d65_6469);
  const editar = async (id: string, campo: "body" | "title", texto: string) => {
    const r = (await a.pedir("kb/node_fetch", { kb_id: kb, node_id: id })) as { state: string };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    doc.clientID = idCliente;
    const antes = Y.encodeStateVector(doc);
    const y = doc.getMap("node").get(campo) as Y.Text;
    y.insert(y.length, texto);
    const update = Buffer.from(Y.encodeStateAsUpdate(doc, antes)).toString("base64");
    const enviado = ahora();
    await a.pedir("kb/node_update", { kb_id: kb, node_id: id, update });
    return { enviado, aceptado: ahora() };
  };
  const ciclo = percentil(
    [...ciclos].sort((x, y) => x - y),
    0.5,
  );
  if (!(ciclo > 0)) throw new Error("no se pudo medir el ciclo del sondeo");
  const cargas: number[] = [];
  const pausa = () => dormir(200 + Math.random() * 3 * ciclo);
  const cuerpo: number[] = [];
  const cuerpoEnvio: number[] = [];
  const acuse: number[] = [];
  /**
   * En qué punto del ciclo cae cada edición: ms desde que acabó la última pasada, leído después del
   * acuse. Si en ese momento hay una pasada en marcha, aún no ha acabado: la fase puede pasar del
   * ciclo.
   */
  const fases: number[] = [];
  for (let k = 0; k < EDICIONES; k++) {
    await pausa();
    cargas.push(loadavg()[0] ?? Number.NaN);
    const id = idDe(1 + Math.floor(azar() * NODOS));
    const marca = `marca${randomBytes(6).toString("hex")}`;
    const pagina = join(dirAlmacen, "paginas", ficheroDePagina(id));
    if (leer(pagina).includes(marca)) throw new Error("la marca ya estaba");
    const { enviado, aceptado } = await editar(id, "body", `\nCambio de la medida ${marca}.\n`);
    const ultima = leer(estado);
    if (ultima !== "") {
      fases.push(
        Date.now() - Date.parse((JSON.parse(ultima) as { ultimaPasada: string }).ultimaPasada),
      );
    }
    const visto = await esperar(() => leer(pagina).includes(marca), 10, PLAZO_MS);
    cuerpo.push(visto - aceptado);
    cuerpoEnvio.push(visto - enviado);
    acuse.push(aceptado - enviado);
  }

  // Lo del cuerpo, guardado ya: si lo de después falla, no se pierde.
  const dirMedidas = join(RAIZ, ".cache", "medidas");
  mkdirSync(dirMedidas, { recursive: true });
  const fecha = new Date().toISOString();
  const fichero = join(dirMedidas, `lector-${fecha.replace(/[:.]/g, "-")}.json`);
  const parcial = {
    fecha,
    parcial: true,
    nodos: NODOS,
    sondeoMs: SONDEO,
    ciclo,
    cuerpo,
    cuerpoEnvio,
    acuse,
    fases,
  };
  writeFileSync(fichero, `${JSON.stringify(parcial, null, 1)}\n`);

  // 6. Latencia de un cambio de título (recompone todas las páginas).
  const titulo: number[] = [];
  for (let k = 0; k < TITULOS; k++) {
    await pausa();
    const id = idDe(1 + Math.floor(azar() * NODOS));
    const marca = ` r${randomBytes(4).toString("hex")}`;
    const { aceptado } = await editar(id, "title", marca);
    const visto = await esperar(
      () => {
        // Buscar la marca en el texto es barato; el JSON (unos cientos de KB) solo se lee si está.
        const e = leer(indice);
        if (!e.includes(marca)) return false;
        const n = (JSON.parse(e) as { id: string; titulo: string }[]).find((x) => x.id === id);
        return n?.titulo.endsWith(marca) === true;
      },
      20,
      PLAZO_MS,
    );
    titulo.push(visto - aceptado);
  }

  const final = JSON.parse(leer(indice)) as { estado: string }[];
  const finalMal = final.filter((e) => e.estado !== "al-dia").length;

  const cargaDespues = loadavg();
  const r = {
    fecha,
    maeCommit: fijado,
    versionDemonio,
    hilos: cpus().length,
    cargaAntes,
    cargaDespues,
    cargasEnLasEdiciones: cargas,
    nodos: NODOS,
    sondeoMs: SONDEO,
    porPagina: POR_PAGINA,
    bytesCuerpos,
    msCompartir,
    paginasPorLista,
    listas,
    gets,
    getsSeguidos,
    composiciones,
    cpuSinAlmacen,
    demonioSinAlmacen,
    demonioConAlmacen,
    primeraPasadaMs: primeraPasada,
    cpuConAlmacen,
    cpuAlmacen,
    segundosReposo,
    ciclos,
    cicloMs: ciclo,
    cuerpo,
    cuerpoEnvio,
    acuse,
    fases,
    titulo,
    finalNoAlDia: finalMal,
    erroresAlmacen: errores,
    registroAlmacen: registro.length,
  };
  writeFileSync(fichero, `${JSON.stringify(r, null, 1)}\n`);

  const pct = (xs: readonly number[]) => xs.map((x) => `${x.toFixed(1)}%`).join(" ");
  const carga = (c: readonly number[]) => c.map((x) => x.toFixed(1)).join(" ");
  const ordenadasCargas = [...cargas].sort((x, y) => x - y);
  console.log(`== medida del almacén de lectura (${r.fecha})`);
  console.log(`demonio: ${versionDemonio}; MAE_COMMIT ${fijado}`);
  console.log(
    `máquina: ${String(r.hilos)} hilos; carga media (1, 5, 15 min) al empezar ${carga(cargaAntes)}, al acabar ${carga(cargaDespues)}; la de 1 min en las ediciones: min ${(ordenadasCargas[0] ?? Number.NaN).toFixed(1)}, max ${(ordenadasCargas[ordenadasCargas.length - 1] ?? Number.NaN).toFixed(1)}`,
  );
  console.log(
    `KB: ${String(NODOS)} nodos, ${String(Math.round(bytesCuerpos / NODOS))} bytes de cuerpo de media; kb/share en ${ms(msCompartir)}; demonio en el puerto ${String(puertoDemonio())}`,
  );
  console.log(
    `lista entera (kb/query.list, ${String(paginasPorLista)} páginas de hasta ${String(POR_PAGINA)}): ${linea(resumir(listas))}`,
  );
  console.log(
    `primera pasada del almacén (compone ${String(NODOS)}; con el arranque de node): ${ms(primeraPasada)}`,
  );
  console.log(
    `ciclo del sondeo en reposo (MAE_WEB_SONDEO_MS=${String(SONDEO)}; entre dos ultimaPasada): ${linea(resumir(ciclos))}`,
  );
  console.log(`kb/query.get de un nodo, con 50 ms entre ellos: ${linea(resumir(gets))}`);
  console.log(`kb/query.get seguidos: ${linea(resumir(getsSeguidos))}`);
  console.log(
    `componer un nodo con mae-org (en este proceso): ${linea(resumir(composiciones))}; todos: ${ms(composiciones.reduce((x, y) => x + y, 0))}`,
  );
  console.log(
    `CPU del demonio sin almacén: proceso mae-daemon ${(demonioSinAlmacen * 100).toFixed(1)}% de un núcleo; docker stats ${pct(cpuSinAlmacen)}`,
  );
  console.log(
    `CPU del demonio con el sondeo en reposo: proceso mae-daemon ${(demonioConAlmacen * 100).toFixed(1)}% de un núcleo; docker stats ${pct(cpuConAlmacen)}`,
  );
  console.log(
    `CPU del almacén en reposo: ${(cpuAlmacen * 100).toFixed(1)}% de un núcleo (${segundosReposo.toFixed(0)} s)`,
  );
  console.log(`acuse de kb/node_update: ${linea(resumir(acuse))}`);
  const lentos = acuse.filter((x) => x > 100).map((x) => ms(x));
  console.log(`acuses de más de 100 ms: ${lentos.length > 0 ? lentos.join(", ") : "ninguno"}`);
  console.log(
    `pausa entre ediciones: 200 ms + U(0, 3 × ${ms(ciclo)}) (el ciclo, p50 de lo medido en reposo)`,
  );
  const deciles = [...fases].sort((x, y) => x - y);
  console.log(
    `fase de las ediciones (ms desde que acabó la última pasada, leído tras el acuse; puede pasar del ciclo, ${ms(ciclo)}): deciles ${[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((q) => percentil(deciles, q).toFixed(0)).join(" ")}`,
  );
  console.log(`CUERPO, del acuse a la página nueva en el almacén: ${linea(resumir(cuerpo))}`);
  console.log(`CUERPO, del envío a la página nueva en el almacén: ${linea(resumir(cuerpoEnvio))}`);
  if (TITULOS > 0) {
    console.log(`TÍTULO, del acuse a indice.json con el título: ${linea(resumir(titulo))}`);
  }
  console.log(
    `al final, nodos no al día: ${String(finalMal)}; errores del almacén: ${String(errores.length)}`,
  );
  console.log(`muestras: ${fichero}`);
}

/** Para el almacén (SIGTERM; si en 5 s no sale, SIGKILL), cierra las conexiones y quita el directorio. */
async function limpiar(): Promise<void> {
  for (const c of conexiones) c.cerrar();
  const p = almacen;
  if (p !== undefined && p.exitCode === null && p.signalCode === null) {
    const salida = new Promise((r) => p.once("exit", r));
    p.kill("SIGTERM");
    if (!(await Promise.race([salida.then(() => true), dormir(5000).then(() => false)]))) {
      p.kill("SIGKILL");
      await Promise.race([salida, dormir(5000)]);
    }
  }
  if (dir !== undefined && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

// Cortada a mano (Ctrl-C, kill, la terminal que se cierra): limpia igual y sale. Una segunda señal
// no espera: mata el almacén y sale ya. Con SIGKILL no corre nada de esto: el almacén sale solo al
// cerrarse su entrada (MAE_WEB_LECTOR_ATADO), y el directorio lo quita la medida siguiente.
let limpiando: Promise<void> | undefined;
let senalRecibida = false;
for (const [senal, salida] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
] as const) {
  process.on(senal, () => {
    if (senalRecibida) {
      console.error(`${senal} otra vez: se sale sin esperar`);
      almacen?.kill("SIGKILL");
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      process.exit(salida);
    }
    senalRecibida = true;
    // Si la limpieza del final ya está en marcha, se espera a esa; si no, empieza.
    console.error(`${senal}: se para la medida`);
    limpiando ??= limpiar();
    void limpiando.finally(() => process.exit(salida));
  });
}

let codigo = 0;
try {
  await medir();
} catch (e) {
  console.error(`la medida falló: ${e instanceof Error ? e.message : String(e)}`);
  codigo = 1;
} finally {
  limpiando ??= limpiar();
  await limpiando;
}
process.exit(codigo);
