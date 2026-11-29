// SPDX-License-Identifier: GPL-3.0-or-later
// La carcasa del editor (ADR-0020): /_/editor/<kb>/… salvo la página de la clave. Lo que dura lo que
// dura la pestaña está aquí: el SharedWorker de la KB (su socket, sus documentos y la sesión), el
// cliente de la pestaña, el worker de mae-org, la columna de las páginas y la cabecera. Cada ruta
// monta su vista en <main> y la desmonta al irse, sin recargar: moverse entre las vistas de una KB no
// abre otra sesión con el demonio.
// Lo primero: las políticas de Trusted Types, antes de cualquier sumidero (confianza.ts).
import { NEGATIVAS_TERMINALES } from "./transporte-c.ts";
import { PUBLISHED_VIEW_ONLY_TEXT } from "./published-view.ts";
import { TEXTOS_CUENTA } from "./textos-clave.ts";
import { montarNuevaPagina } from "./vista-paginas.ts";
import "./confianza.ts";
import "../componentes/web-awesome.ts";
import { barraConTeclado, ponerIconos } from "../componentes/iconos.ts";
import { columnasRecordadas, montarPestanas } from "../componentes/marco.ts";
import { themeControls } from "../../vendor/mae-sitio/router.js";
import { ClienteMaeOrg } from "../mae-org/cliente.ts";
import { clicPropio, enrutar } from "./enrutador.ts";
import { identidad } from "./identidad.ts";
import type { NodoDelIndice } from "./mensajes.ts";
import {
  baseLector,
  enlace,
  enlaceLector,
  leerParametros,
  nombreTrabajador,
  type Parametros,
} from "./parametros.ts";
import { ClientePestana } from "./pestana.ts";
import { montarHistoria, montarListaMaestra, montarRevision } from "./revision-vista.ts";
import { FLOOR_MODEL_NODE, mountFloorsView } from "./vista-plantas.ts";
import { FLOORS_TEXT } from "./textos-plantas.ts";
import { uiLanguage } from "./idioma.ts";
import { usableKbTitle } from "./titulo-kb.ts";
import { SessionGate } from "./sesion-lista.ts";
import { leerRuta, rutaDe, type Ruta } from "./rutas.ts";
import { ClienteSesion, montarSesion } from "./sesion.ts";
import { textoDeConexion, CADA_GUARDADO_MS, guardadoHace } from "./estado-conexion.ts";
import { montarClave } from "./clave-barra.ts";
import { ClienteClave } from "./clave-trabajador.ts";
import { montarNodo } from "./vista-nodo.ts";

const porId = (id: string): HTMLElement => {
  const e = document.getElementById(id);
  if (e === null) throw new Error(`la carcasa no tiene #${id}`);
  return e;
};

// El marco (ADR-0019): las columnas plegadas que se recordaban, los iconos, las pestañas, el modo y
// la paleta, antes de lo demás.
columnasRecordadas();
ponerIconos();
const elMarco = porId("marco");
montarPestanas(elMarco);
// El modo y las paletas: el componente de MAE, el mismo que el del lector (ADR-0019).
themeControls(window).init({ root: document });
porId("atras").addEventListener("click", () => {
  history.back();
});
porId("adelante").addEventListener("click", () => {
  history.forward();
});

const elVista = porId("vista");
const elDerecha = porId("col-der");
const elEstado = porId("estado");
const elLista = porId("nodos") as HTMLUListElement;
const elAviso = porId("aviso");
const elFiltro = porId("filtro") as HTMLInputElement;

const inicial = leerRuta(location.pathname);
if (inicial === null || inicial.vista === "clave") {
  // La página de la clave la sirve el servidor aparte; una ruta que no es del editor no tiene vista.
  elEstado.dataset["estado"] = "bloqueado";
  elEstado.textContent = "esta dirección no es una vista del editor: revisa el enlace";
  document.body.dataset["listo"] = "error";
  throw new Error(`ruta del editor no válida: ${location.pathname}`);
}
const parametros: Parametros = leerParametros(inicial.kb, location.search);
const { editor, kb, url } = parametros;

// La cabecera: la KB y los enlaces de la KB, con la consulta de la URL (las identidades de prueba).
(porId("al-indice") as HTMLAnchorElement).href = enlace(parametros, { vista: "indice" });
const elRutaKb = porId("ruta-kb") as HTMLAnchorElement;
elRutaKb.href = enlace(parametros, { vista: "indice" });
const elNombreKb = porId("nombre-kb") as HTMLAnchorElement;
elNombreKb.href = enlace(parametros, { vista: "indice" });
/** El título de la KB (de kb/query.my_kbs); hasta que llega, «la KB», nunca su identificador a la vista. */
let tituloKb: string | undefined;
const ponerNombreKb = () => {
  const nombre = tituloKb ?? "la KB";
  for (const el of [elRutaKb, elNombreKb]) {
    el.textContent = nombre;
    // El identificador, para quien lo busque, sin ocupar la cabecera.
    el.title = kb;
  }
};
ponerNombreKb();
/** Los títulos de las KB de quien entró (kb/query.my_kbs), los que dicen algo (titulo-kb.ts). */
const titulosKbs = new Map<string, string>();
/** La barra de la sesión, si la hay (para pedir otra vez las KB al volver la conexión). */
let barraSesion: { refrescarKbs: () => void } | undefined;
(porId("a-revision") as HTMLAnchorElement).href = enlace(parametros, { vista: "revisiones" });
const aPlantas = porId("a-plantas") as HTMLAnchorElement;
aPlantas.href = enlace(parametros, { vista: "plantas" });
// Su nombre, del catálogo de la vista (la propuesta de idiomas: el inglés por omisión).
aPlantas.textContent = FLOORS_TEXT[uiLanguage()].title;
const aClave = porId("a-clave") as HTMLAnchorElement;
aClave.href = enlace(parametros, { vista: "clave" });

const trabajador = new SharedWorker(new URL("./trabajador-compartido.ts", import.meta.url), {
  type: "module",
  name: nombreTrabajador(parametros),
});
const cliente = new ClientePestana(trabajador.port, { editor, kb, url });
// Con la sesión del servidor (la configuración, nunca la URL: identidad.ts): entrar, salir y quién
// es, y las KB de quien entró. Sin ella (los tokens de desarrollo), no hay clave que vincular.
if (identidad().tipo === "servidor") {
  barraSesion = montarSesion(porId("zona-sesion"), new ClienteSesion(trabajador.port), {
    conKbs: true,
    kbActual: kb,
    enlacesMenu: [
      { id: "menu-revision", texto: "Revisión", href: enlace(parametros, { vista: "revisiones" }) },
      {
        id: "menu-plantas",
        texto: FLOORS_TEXT[uiLanguage()].title,
        href: enlace(parametros, { vista: "plantas" }),
      },
      { id: "menu-clave", texto: "Tu clave de MAE", href: enlace(parametros, { vista: "clave" }) },
    ],
    enlaceKb: (otra) => enlace({ ...parametros, kb: otra }, { vista: "indice" }),
    alKbs: (kbs) => {
      for (const k of kbs) {
        const t = usableKbTitle(k.title, k.kb_id);
        if (t === undefined) titulosKbs.delete(k.kb_id);
        else titulosKbs.set(k.kb_id, t);
      }
      const titulo = usableKbTitle(kbs.find((k) => k.kb_id === kb)?.title, kb);
      if (titulo === undefined || titulo === tituloKb) return;
      tituloKb = titulo;
      ponerNombreKb();
      pintarCabecera(actual);
    },
  });
  // La clave para editar, en el SharedWorker (clave-barra.ts): solo donde el editor firma.
  montarClave(
    porId("zona-sesion"),
    new ClienteClave(trabajador.port),
    enlace(parametros, { vista: "clave" }),
  );
} else {
  aClave.hidden = true;
}

// El worker de mae-org, uno por pestaña y solo si hace falta (la primera vista de un nodo): cargar su
// WASM una vez, no en cada nodo.
let maeOrg: ClienteMaeOrg | undefined;
const elMaeOrg = (): ClienteMaeOrg =>
  (maeOrg ??= new ClienteMaeOrg(
    new Worker(new URL("../mae-org/worker.ts", import.meta.url), { type: "module" }),
  ));

// El turno de cada nodo en la pestaña (vista-nodo.ts): una vista lo toma antes de abrirlo y lo suelta
// después de cerrarlo.
const turnos = new Map<string, Promise<void>>();
const turno = (id: string): Promise<() => void> => {
  const antes = turnos.get(id) ?? Promise.resolve();
  let soltar!: () => void;
  const mio = new Promise<void>((ok) => {
    soltar = ok;
  });
  const cadena = antes.then(() => mio);
  turnos.set(id, cadena);
  void cadena.then(() => {
    if (turnos.get(id) === cadena) turnos.delete(id);
  });
  return antes.then(() => soltar);
};

// La columna de las páginas: el índice vivo de la KB, filtrado por lo que se escriba.
let indice: readonly NodoDelIndice[] | undefined;
const suscritos = new Set<(nodos: readonly NodoDelIndice[]) => void>();
let actual: Ruta = inicial;

/** Para el filtro: sin mayúsculas ni acentos. */
const plano = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es");

/**
 * Las páginas del índice que tienen `filtro` en el título o en el id, por título (y a igual título por
 * id: siempre en el mismo orden), cada una un enlace a su vista; y el aviso si no hay ninguna. Lo
 * usan la columna de las páginas y el centro del índice.
 */
function paginasDe(
  nodos: readonly NodoDelIndice[],
  texto: string,
): { filas: HTMLLIElement[]; aviso: string } {
  const filtro = plano(texto.trim());
  const orden = [...nodos]
    .sort((a, b) => a.titulo.localeCompare(b.titulo) || a.id.localeCompare(b.id))
    .filter(
      (n) => filtro === "" || plano(n.titulo).includes(filtro) || plano(n.id).includes(filtro),
    );
  // Solo texto (textContent): un título nunca se lee como marcado.
  const filas = orden.map((n) => {
    const li = document.createElement("li");
    li.dataset["nodo"] = n.id;
    const a = document.createElement("a");
    a.href = enlace(parametros, { vista: "nodo", nodo: n.id });
    if (actual.vista === "nodo" && actual.nodo === n.id) a.setAttribute("aria-current", "page");
    // Aislado (bdi): un título con texto de derecha a izquierda no descoloca lo de al lado.
    const titulo = document.createElement("bdi");
    titulo.textContent = n.titulo;
    a.append(titulo);
    // El id, para quien lo busque (el filtro también lo mira), sin ocupar la lista.
    a.title = n.id;
    li.append(a);
    return li;
  });
  const aviso =
    nodos.length === 0
      ? "esta KB no tiene páginas"
      : orden.length === 0
        ? "ninguna página tiene eso en el título"
        : "";
  return { filas, aviso };
}

const pintarLista = () => {
  if (indice === undefined) return;
  const { filas, aviso } = paginasDe(indice, elFiltro.value);
  elLista.replaceChildren(...filas);
  elAviso.textContent = aviso;
};
elFiltro.addEventListener("input", pintarLista);
cliente.alIndice = (nodos) => {
  indice = nodos;
  pintarLista();
  // El nombre de la vista (el título del nodo) sale del índice: llega después de pintarla.
  pintarCabecera(actual);
  for (const f of suscritos) f(nodos);
};
let estadoAntes: string | undefined;
/**
 * Si hay algo sin mandar (lo dice el SharedWorker): entonces, antes de irse de la página, el navegador
 * pregunta. Si esta pestaña es la última, el SharedWorker se cierra con ella y se perdería.
 */
let hayPendiente = false;
addEventListener("beforeunload", (ev) => {
  if (!hayPendiente) return;
  ev.preventDefault();
  // Los navegadores que aún lo piden para preguntar (el tipo de TypeScript lo da por booleano).
  (ev as unknown as { returnValue: string }).returnValue = "";
});
// «Termina de preparar tu cuenta» (el flujo 13): si el demonio no deja entrar porque la cuenta no
// tiene clave vinculada, un aviso arriba del centro, con el porqué y el camino a la página de la clave
// (antes, solo una línea en la cabecera). Se vuelve a poner tras pintar cada vista.
// Solo la versión publicada (MAE, ADR-113 enmienda 5): el demonio no da el borrador a quien solo
// lee; aquí se dice y se lleva al lector (la misma página, si hay un lector configurado). Se vuelve a
// poner tras pintar cada vista, como el de la cuenta.
let publishedViewOnly = false;
function renderPublishedViewNotice(): void {
  const previous = document.getElementById("published-view-notice");
  if (!publishedViewOnly) {
    previous?.remove();
    return;
  }
  if (previous) return;
  const notice = document.createElement("section");
  notice.id = "published-view-notice";
  notice.className = "preparar-cuenta";
  notice.setAttribute("aria-labelledby", "h-published-view");
  const h = document.createElement("h2");
  h.id = "h-published-view";
  h.textContent = "Solo la versión publicada";
  const p = document.createElement("p");
  p.textContent = PUBLISHED_VIEW_ONLY_TEXT;
  notice.append(h, p);
  const href = enlaceLector(baseLector(), kb, actual.vista === "nodo" ? actual.nodo : undefined);
  if (href !== null) {
    const a = document.createElement("a");
    a.className = "boton-enlace";
    a.href = href;
    a.textContent = "Leer la versión publicada";
    notice.append(a);
  }
  elVista.prepend(notice);
}
let sinClaveVinculada = false;
function pintarAvisoCuenta(): void {
  const viejo = document.getElementById("preparar-cuenta");
  if (!sinClaveVinculada) {
    viejo?.remove();
    return;
  }
  if (viejo) return;
  const aviso = document.createElement("section");
  aviso.id = "preparar-cuenta";
  aviso.className = "preparar-cuenta";
  aviso.setAttribute("aria-labelledby", "h-preparar-cuenta");
  const h = document.createElement("h2");
  h.id = "h-preparar-cuenta";
  h.textContent = TEXTOS_CUENTA.titulo;
  const p = document.createElement("p");
  p.textContent = TEXTOS_CUENTA.porque;
  const a = document.createElement("a");
  a.className = "boton-enlace";
  a.href = enlace(parametros, { vista: "clave" });
  a.textContent = TEXTOS_CUENTA.ir;
  aviso.append(h, p, a);
  elVista.prepend(aviso);
}
// «Guardado hace …» (como un documento compartido): desde la última vez que lo escrito llegó (lo
// pendiente pasó a nada con la conexión en línea); se vuelve a decir cada CADA_GUARDADO_MS.
const elGuardado = porId("guardado");
let ultimoGuardado: number | undefined;
let estadoGuardado: { estado: string; pendiente: boolean } = { estado: "", pendiente: false };
const pintarGuardado = () => {
  const al = estadoGuardado.estado === "en-linea" && !estadoGuardado.pendiente;
  elGuardado.textContent =
    al && ultimoGuardado !== undefined ? guardadoHace(Date.now() - ultimoGuardado) : "";
};
setInterval(pintarGuardado, CADA_GUARDADO_MS);
/** Sin conexión (o parado) con algo sin mandar: «Guardar una copia» en la vista del nodo. */
function pintarGuardarCopia(): void {
  const copia = document.getElementById("guardar-copia");
  if (copia)
    copia.hidden = !(
      estadoGuardado.pendiente &&
      estadoGuardado.estado !== "en-linea" &&
      estadoGuardado.estado !== "sincronizando"
    );
}
/** La sesión con MAE para las vistas que leen al abrirse (sesion-lista.ts). */
const sesion = new SessionGate(cliente.estado);
cliente.alCambiarEstado = (e) => {
  sesion.update(e);
  const antes = sinClaveVinculada;
  // El detalle es el texto de la negativa seguido de su código (transporte-c.ts, SesionRechazada).
  const sinVincular = NEGATIVAS_TERMINALES["identity_not_bound"];
  sinClaveVinculada = sinVincular !== undefined && (e.detalle?.startsWith(sinVincular) ?? false);
  if (antes !== sinClaveVinculada) pintarAvisoCuenta();
  const publishedBefore = publishedViewOnly;
  publishedViewOnly = e.detalle === PUBLISHED_VIEW_ONLY_TEXT;
  if (publishedBefore !== publishedViewOnly) renderPublishedViewNotice();
  const pendienteAntes = estadoGuardado.pendiente;
  estadoGuardado = { estado: e.estado, pendiente: e.pendiente === true };
  if (e.estado === "en-linea" && e.pendiente !== true && pendienteAntes)
    ultimoGuardado = Date.now();
  pintarGuardado();
  pintarGuardarCopia();
  // La conexión vuelve: las KB, otra vez (la pertenencia pudo cambiar mientras).
  if (e.estado === "en-linea" && estadoAntes === "sin-conexion") barraSesion?.refrescarKbs();
  estadoAntes = e.estado;
  elEstado.dataset["estado"] = e.estado;
  hayPendiente = e.pendiente === true;
  elEstado.dataset["pendiente"] = String(hayPendiente);
  elEstado.textContent = textoDeConexion(e.estado, e.detalle, e.pendiente);
  // Entero en su title: en la cabecera se corta a una línea.
  elEstado.title = elEstado.textContent;
  // La sesión terminó (ya no es miembro, otro con su identidad…): la lista ya no vale.
  if (e.estado === "bloqueado" || e.estado === "cerrado") {
    indice = undefined;
    elLista.replaceChildren();
    elAviso.textContent = "la lista ya no vale: mira el estado";
  }
};
cliente.pedirIndice();
// «Nueva página» (columna de las páginas): la crea el SharedWorker y se va a ella.
montarNuevaPagina(
  document,
  (titulo) => cliente.crearPagina(titulo),
  (nodo) => enlace(parametros, { vista: "nodo", nodo }),
);
const alIndice = (f: (nodos: readonly NodoDelIndice[]) => void): (() => void) => {
  suscritos.add(f);
  if (indice !== undefined) f(indice);
  return () => {
    suscritos.delete(f);
  };
};

/** El nombre de la vista, para el título de la pestaña y la ruta de la cabecera. */
const nombreDe = (r: Ruta): string =>
  r.vista === "nodo"
    ? (indice?.find((n) => n.id === r.nodo)?.titulo ?? r.nodo)
    : r.vista === "revisiones"
      ? "Revisión de documentos"
      : r.vista === "plantas"
        ? FLOORS_TEXT[uiLanguage()].title
        : "Índice";

const pintarCabecera = (r: Ruta) => {
  const nombre = nombreDe(r);
  document.title = `${nombre} · ${tituloKb ?? "la KB"} · mae-web`;
  porId("ruta-actual").textContent = r.vista === "indice" ? "" : nombre;
  porId("ruta-sep").hidden = r.vista === "indice";
  // «Ver»: lo mismo en el lector, si hay uno configurado.
  document.getElementById("a-ver")?.remove();
  const aVer = enlaceLector(baseLector(), kb, r.vista === "nodo" ? r.nodo : undefined);
  if (aVer !== null && r.vista !== "revisiones") {
    const a = document.createElement("a");
    a.id = "a-ver";
    a.href = aVer;
    a.textContent = "Ver";
    porId("enlaces-kb").prepend(a);
  }
  for (const a of elLista.querySelectorAll("a")) {
    const li = a.closest("li");
    if (r.vista === "nodo" && li?.dataset["nodo"] === r.nodo)
      a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
};

let desmontar: () => void = () => undefined;

const plantilla = (id: string): DocumentFragment =>
  (porId(id) as HTMLTemplateElement).content.cloneNode(true) as DocumentFragment;

const lista = (estado: "1" | "error") => {
  document.body.dataset["listo"] = estado;
};

/** Monta la vista de `r` en <main>, desmontando la de antes. */
function pintar(r: Ruta): void {
  desmontar();
  desmontar = () => undefined;
  delete document.body.dataset["listo"];
  actual = r;
  pintarCabecera(r);
  // La columna derecha es de la vista de un nodo: en las demás, vacía y fuera.
  elDerecha.replaceChildren();
  elMarco.toggleAttribute("data-sin-derecha", r.vista !== "nodo");
  porId("plegar-der").hidden = r.vista !== "nodo";
  if (r.vista === "nodo") {
    elVista.replaceChildren(plantilla("t-nodo"));
    elDerecha.replaceChildren(plantilla("t-nodo-der"));
    ponerIconos(elVista);
    barraConTeclado(porId("barra"));
    desmontar = montarNodo(
      { centro: elVista, derecha: elDerecha },
      {
        cliente,
        maeOrg: elMaeOrg,
        alIndice,
        turno,
        lista,
        indice: enlace(parametros, { vista: "indice" }),
        kb,
        revisiones: enlace(parametros, { vista: "revisiones" }),
      },
      r.nodo,
    );
    return;
  }
  if (r.vista === "plantas") {
    elVista.replaceChildren(plantilla("t-plantas"));
    // La página del mapa, por su id fijo en la KB (acordado con MAE: FLOOR_MODEL_NODE).
    desmontar = mountFloorsView(
      porId("plantas"),
      cliente,
      // La página de un elemento, también en otra KB (un procedimiento, una política).
      (pagina) =>
        `${rutaDe({ vista: "nodo", kb: pagina.kb, nodo: pagina.nodeId })}${parametros.consulta}`,
      () => Promise.resolve(FLOOR_MODEL_NODE),
      (read) => sesion.once(read),
      (otra) => titulosKbs.get(otra),
    );
    return;
  }
  if (r.vista === "revisiones") {
    elVista.replaceChildren(plantilla("t-revisiones"));
    const raiz = porId("revision");
    montarRevision(raiz, { kb });
    montarListaMaestra(raiz, { kb });
    montarHistoria(raiz, { kb });
    lista("1");
    return;
  }
  elVista.replaceChildren(plantilla("t-indice"));
  // El centro del índice: sus páginas, con su filtro (en el teléfono la columna de las páginas es un
  // cajón cerrado: sin esto, el índice no enseñaba ninguna).
  const resumen = porId("indice-resumen");
  const filtroIndice = porId("filtro-indice") as HTMLInputElement;
  const paginas = porId("indice-paginas");
  const avisoIndice = porId("indice-aviso");
  let ultimos: readonly NodoDelIndice[] = [];
  const pintarIndice = () => {
    const { filas, aviso } = paginasDe(ultimos, filtroIndice.value);
    paginas.replaceChildren(...filas);
    avisoIndice.textContent = aviso;
  };
  filtroIndice.addEventListener("input", pintarIndice);
  desmontar = alIndice((nodos) => {
    ultimos = nodos;
    resumen.textContent = `${String(nodos.length)} ${nodos.length === 1 ? "página" : "páginas"}`;
    pintarIndice();
    lista("1");
  });
}

/** La clave de una ruta: dos rutas con la misma son la misma vista (no se vuelve a montar). */
const claveDe = (r: Ruta) => (r.vista === "nodo" ? `nodo/${r.nodo}` : r.vista);

pintar(inicial);
pintarAvisoCuenta();
renderPublishedViewNotice();
pintarGuardarCopia();
enrutar({
  esDeAqui(u) {
    const r = leerRuta(u.pathname);
    // Otra KB, o la página de la clave, o con otro editor (otro SharedWorker): página nueva.
    return (
      r !== null &&
      r.kb === kb &&
      r.vista !== "clave" &&
      (new URLSearchParams(u.search).get("editor") ?? "editor-a") === editor
    );
  },
  ir(u, como) {
    const r = leerRuta(u.pathname);
    if (r === null || r.kb !== kb || r.vista === "clave") {
      location.reload();
      return;
    }
    if (claveDe(r) === claveDe(actual)) return;
    pintar(r);
    pintarAvisoCuenta();
    renderPublishedViewNotice();
    pintarGuardarCopia();
    if (como === "clic") {
      // El foco, al contenido nuevo (quien usa un lector de pantalla oye dónde está), y arriba.
      elVista.focus({ preventScroll: true });
      scrollTo(0, 0);
    }
  },
});

// Intro en el filtro abre la primera página que queda.
elFiltro.addEventListener("keydown", (e) => {
  const { defaultPrevented, metaKey, ctrlKey, shiftKey, altKey } = e;
  if (
    e.key !== "Enter" ||
    clicPropio({ defaultPrevented, button: 0, metaKey, ctrlKey, shiftKey, altKey })
  )
    return;
  e.preventDefault();
  elLista.querySelector("a")?.click();
});

addEventListener("pagehide", (e: PageTransitionEvent) => {
  // Si la página va a la caché de ida y vuelta (persisted), puede volver: no se despide, pero su cursor
  // deja de anunciarse (presencia).
  if (e.persisted) cliente.oculta();
  else cliente.adios();
});
