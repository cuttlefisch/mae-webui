// SPDX-License-Identifier: GPL-3.0-or-later
// La carcasa del editor (ADR-0020): /_/editor/<kb>/… salvo la página de la clave. Lo que dura lo que
// dura la pestaña está aquí: el SharedWorker de la KB (su socket, sus documentos y la sesión), el
// cliente de la pestaña, el worker de mae-org, la columna de las páginas y la cabecera. Cada ruta
// monta su vista en <main> y la desmonta al irse, sin recargar: moverse entre las vistas de una KB no
// abre otra sesión con el demonio.
// Lo primero: las políticas de Trusted Types, antes de cualquier sumidero (confianza.ts).
import { buildTopNotice } from "./aviso-arriba.ts";
import { PUBLISHED_VIEW_TEXT } from "./published-view.ts";
import { paginaRetirada } from "./retirada.ts";
import { TEXTOS_CUENTA, useKeyLanguage } from "./textos-clave.ts";
import { CONTROLS_TEXT } from "./textos-controles.ts";
import { onNoSession } from "./no-session.ts";
import { mountDialogs } from "./dialogos.ts";
import { irA } from "./ir.ts";
import { montarNuevaPagina, textoDeNegativaPagina } from "./vista-paginas.ts";
import { montarDeshacer, montarPapelera } from "./papelera.ts";
import "./confianza.ts";
import "../componentes/web-awesome.ts";
import { barraConTeclado, ponerIconos } from "../componentes/iconos.ts";
import { columnasRecordadas, montarPestanas } from "../componentes/marco.ts";
import { themeControls } from "../../vendor/mae-sitio/router.js";
import { ClienteMaeOrg } from "../mae-org/cliente.ts";
import { enrutar } from "./enrutador.ts";
import { identidad } from "./identidad.ts";
import type { Motivo, NodoDelIndice } from "./mensajes.ts";
import {
  baseLector,
  enlace,
  enlacePagina,
  enlaceDeRevision,
  enlaceLector,
  leerParametros,
  type Parametros,
} from "./parametros.ts";
import { ClientePestana, ErrorDeLectura } from "./pestana.ts";
import { abrirTrabajador } from "./trabajador-pestana.ts";
import { setPreviewRead } from "./vista-enlace.ts";
import { montarHistoria, montarListaMaestra, montarRevision } from "./revision-vista.ts";
import { montarPolitica } from "./politica-vista.ts";
import { listaDe, montarIndicePublicado, montarPaginaPublicada } from "./vista-publicada.ts";
import { capabilitiesForAutoKey, llamarCapacidades, queRepintar } from "./solo-lectura.ts";
import { floorsLinkShown } from "./plantas-enlace.ts";
import { signsInKb } from "./sesion-servidor.ts";
import {
  readsPublishedOnly,
  showsKeyNotice,
  viaDirectory,
  type ReadAccess,
} from "./directory-reader.ts";
import { newsLink, propertiesOf } from "./novedades.ts";
import {
  listaTrabajoDe,
  montarIndiceSoloLectura,
  montarPaginaSoloLectura,
} from "./vista-solo-lectura.ts";
import {
  FLOOR_MODEL_NODE,
  mountFloorsView,
  NO_PAGE,
  requestDerivedModel,
} from "./vista-plantas.ts";
import { otherKbsFor, type ReaderKb } from "./plantas-otra-kb.ts";
import { storageOrNone } from "./almacen-navegador.ts";
import { usableKbTitle } from "./titulo-kb.ts";
import { SessionGate } from "./sesion-lista.ts";
import { leerRuta, rutaDe, type Ruta } from "./rutas.ts";
import { altaDeEstado, type Estado } from "./oidc.ts";
import { ClienteSesion, montarSesion } from "./sesion.ts";
import { CADA_GUARDADO_MS, ESTADO_SOLO_LECTURA, guardadoHace } from "./estado-conexion.ts";
import { mountShellHeader, rememberTitles, tabTitle, viewName } from "./cabecera.ts";
import { montarClave, type KeyControl } from "./clave-barra.ts";
import { newPageShown, ownsKb, policyShown, writesKb } from "./papel-kb.ts";
import { ClienteClave } from "./clave-trabajador.ts";
import { CLAVE_NUEVA, enlaceClaveDesde } from "./clave-volver.ts";
import { montarNodo } from "./vista-nodo.ts";
import { ColumnaLector, fuenteDelGrafo, type VistaColumna } from "./columna-lector.ts";
import { RightColumn } from "./vista-derecha.ts";
import { RightColumnSlot } from "./right-column-slot.ts";
import { uiLanguage } from "./idioma.ts";
import { languageControl } from "./selector-idioma.ts";
import { NO_ACCESS, isNoAccess, noAccessSentence, onTabSeen } from "./no-access.ts";
import { HEADER_TEXT } from "./textos-cabecera.ts";
import { RIGHT_TEXT } from "./textos-derecha.ts";
import { searchReader } from "./buscar.ts";
import { leftText, mountLeftColumn, setLeftColumnText } from "./columna-izquierda.ts";
import { folderOf, HOME_ID } from "./explorador.ts";
import { propertyEdges, trailWithHome } from "./carpetas.ts";
import { paginaPublicada, publishedFill } from "./explorador-publicado.ts";
import type { FilaPublicada } from "./publicada.ts";
import { etiquetaDe, mountIndexView, tagParams, type ListState } from "./vista-indice.ts";
import {
  accountNoticeAction,
  autoKeyAllowed,
  claimAutoAttempt,
  firstValue,
  gatherAutoKeyFacts,
  withAuto,
} from "./auto-key.ts";

const porId = (id: string): HTMLElement => {
  const e = document.getElementById(id);
  if (e === null) throw new Error(`la carcasa no tiene #${id}`);
  return e;
};

// El marco (ADR-0019): las columnas plegadas que se recordaban, los iconos, las pestañas, el modo y
// la paleta, antes de lo demás.
columnasRecordadas();
ponerIconos();
document.documentElement.lang = uiLanguage();
useKeyLanguage(uiLanguage());
mountDialogs(document, CONTROLS_TEXT[uiLanguage()]);
const elMarco = porId("marco");
montarPestanas(elMarco);
// El modo y las paletas: el componente de MAE, el mismo que el del lector (ADR-0019); antes, los textos
// de la columna izquierda (su menú los toma al montarse).
setLeftColumnText();
themeControls(window).init({ root: document });
// La cabecera (cabecera.ts): sus textos, el historial, la ruta, el estado y las acciones de la KB.
const cabecera = mountShellHeader();
// El idioma (ADR-0022): en el menú de la cuenta; sin él (sin sesión), al pie de la columna izquierda
// (estilos-controles.css lo esconde mientras el menú está).
const newLanguageControl = () =>
  languageControl(document, uiLanguage(), () => {
    location.reload();
  });
const languageWithoutMenu = newLanguageControl();
languageWithoutMenu.classList.add("idioma-sin-menu");
porId("pie-izq").before(languageWithoutMenu);

const elVista = porId("vista");
/** «Deshacer» tras borrar una página (papelera.ts): en la carcasa, que sigue al ir al índice. */
let deshacer: ((id: string, titulo: string) => void) | undefined;
const avisarBorrada = (id: string, titulo: string) => {
  deshacer ??= montarDeshacer(document.body, {
    restaurar: (nodo, t) => cliente.renombrarEnLista(nodo, t),
    hrefOf: (nodo) => enlacePagina(parametros, nodo),
    negativa: (e) => textoDeNegativaPagina(e),
    text: CONTROLS_TEXT[uiLanguage()].bin,
    cerrar: CONTROLS_TEXT[uiLanguage()].dialog.close,
  });
  deshacer(id, titulo);
};
const elDerecha = porId("col-der");

const inicial = leerRuta(location.pathname);
if (inicial === null || inicial.vista === "clave") {
  // La página de la clave la sirve el servidor aparte; una ruta que no es del editor no tiene vista.
  cabecera.paintStatus("bloqueado", cabecera.text.notAnEditorView, false);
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
  const nombre = tituloKb ?? cabecera.text.kbFallback;
  for (const el of [elRutaKb, elNombreKb]) {
    el.textContent = nombre;
    // El identificador, para quien lo busque, sin ocupar la cabecera.
    el.title = kb;
  }
};
ponerNombreKb();
/** Los títulos de las KB de quien entró (kb/query.my_kbs), los que dicen algo (titulo-kb.ts). */
const titulosKbs = new Map<string, string>();
/** Las KB de quien entró, la última lista (kb/query.my_kbs), y quién la espera (la vista de plantas). */
let misKbs: readonly ReaderKb[] | undefined;
const oyentesKbs = new Set<(kbs: readonly ReaderKb[]) => void>();
const conMisKbs = (on: (kbs: readonly ReaderKb[]) => void): (() => void) => {
  if (misKbs !== undefined) on(misKbs);
  oyentesKbs.add(on);
  return () => oyentesKbs.delete(on);
};
/** La barra de la sesión, si la hay (para pedir otra vez las KB al volver la conexión). */
let barraSesion: { refrescarKbs: () => void } | undefined;
/** El buzón de MAE_WEB_CONTACTO_ACCESO, el último que dijo la sesión (/_/yo): para agent_forbidden. */
let contactoAcceso: string | undefined;
const contacto = () => contactoAcceso;
(porId("a-revision") as HTMLAnchorElement).href = enlace(parametros, { vista: "revisiones" });
(porId("a-plantas") as HTMLAnchorElement).href = enlace(parametros, { vista: "plantas" });
const aClave = porId("a-clave") as HTMLAnchorElement;
aClave.href = enlace(parametros, { vista: "clave" });
/**
 * Los enlaces a la página de la clave, con la vista de ahora para volver a ella al crearla
 * (clave-volver.ts): el de la cabecera, el del menú de la sesión y el del panel de la clave.
 */
const enlazarClave = (r: Ruta) => {
  const href = enlaceClaveDesde(parametros, r);
  aClave.href = href;
  const menu = document.getElementById("menu-clave");
  if (menu instanceof HTMLAnchorElement) menu.href = href;
  clave?.enlace(href);
};

const trabajador = abrirTrabajador(parametros);
const cliente = new ClientePestana(trabajador.port, { editor, kb, url });
setPreviewRead((metodo, params) => cliente.leer(metodo, params));
// Con la sesión del servidor (la configuración, nunca la URL: identidad.ts): entrar, salir y quién
// es, y las KB de quien entró. Sin ella (los tokens de desarrollo), no hay clave que vincular.
const sesionServidor = identidad().tipo === "servidor";
/** Si se puede escribir en esta KB (kb/query.my_kbs, papel-kb.ts), o undefined mientras no se sabe. */
let escribe: boolean | undefined;
/** Si se es propietario de esta KB (kb/query.my_kbs), o undefined mientras no se sabe. */
let propietario: boolean | undefined;
/** La sección de la política en la página de las revisiones, si está montada. */
let seccionPolitica: { show(si: boolean): void } | undefined;
let clave: KeyControl | undefined;
/** El cliente de la clave del SharedWorker: la huella vinculada, para el «tú» del historial. */
let clienteClave: ClienteClave | undefined;
/** Quién quiere saber cuándo cambia esa huella (el historial de la página abierta). */
const oyentesYo = new Set<() => void>();
/** Quién quiere saber cuándo queda todo guardado (la fila de la revisión de la página abierta). */
const oyentesGuardado = new Set<() => void>();
let yoDicho: string | undefined;
/**
 * Si la KB es de solo lectura (solo-lectura.ts: la réplica de un repositorio de publicación): lo dice
 * el demonio por HTTP al arrancar. Entonces nadie escribe en ella: el índice y las páginas se leen de
 * su copia de trabajo por HTTP, sin editor, y no se enseña nada que escriba.
 */
let soloLectura = false;
/**
 * La portada de la KB: la que declara el operador (home_node, de kb/query.capabilities), al llegar; hasta
 * entonces, o sin ella, HOME_ID. De ella salen «Novedades», la línea bajo el título, la raíz
 * de las carpetas y las migas.
 */
let portadaId = HOME_ID;
/** Si se puede escribir aquí: por el papel (kb/query.my_kbs), y nunca en una KB de solo lectura. */
const puedeEscribir = (): boolean | undefined => (soloLectura ? false : escribe);
/** «New page», solo a quien puede escribir (con la sesión del servidor, hasta saberlo, no). */
const pintarNuevaPagina = () => {
  porId("nueva-pagina").hidden = soloLectura || !newPageShown(sesionServidor, puedeEscribir());
};
pintarNuevaPagina();
if (sesionServidor) {
  const clienteSesion = new ClienteSesion(trabajador.port);
  barraSesion = montarSesion(porId("zona-sesion"), clienteSesion, {
    conKbs: true,
    kbActual: kb,
    language: uiLanguage(),
    languageControl: newLanguageControl(),
    enlacesMenu: [
      {
        id: "menu-revision",
        texto: cabecera.text.review,
        href: enlace(parametros, { vista: "revisiones" }),
      },
      {
        id: "menu-plantas",
        texto: cabecera.text.floors,
        href: enlace(parametros, { vista: "plantas" }),
      },
      {
        id: "menu-clave",
        texto: cabecera.text.yourKey,
        href: enlace(parametros, { vista: "clave" }),
      },
    ],
    enlaceKb: (otra) => enlace({ ...parametros, kb: otra }, { vista: "indice" }),
    onEnded: (ended) => {
      sessionEnded = ended
        ? {
            signIn: () => {
              clienteSesion.entrar();
            },
          }
        : undefined;
      renderSessionEnded();
    },
    // Lo que se ve lo leyó la persona de antes, y la de ahora puede no poder leerlo: se lee otra vez, con
    // su sesión. Con algo sin mandar, no: se perdería (y la identidad que cambia ya para el editor).
    onOtherPerson: () => {
      if (!hayPendiente) location.reload();
    },
    alKbs: (kbs) => {
      // Si puede escribir en esta KB, por su papel: «New page» y la clave, solo entonces.
      escribe = writesKb(kbs, kb);
      propietario = ownsKb(kbs, kb);
      seccionPolitica?.show(policyShown(sesionServidor, propietario));
      pintarNuevaPagina();
      clave?.setWrites(puedeEscribir());
      for (const k of kbs) {
        const t = usableKbTitle(k.title, k.kb_id);
        if (t === undefined) titulosKbs.delete(k.kb_id);
        else titulosKbs.set(k.kb_id, t);
      }
      misKbs = kbs;
      for (const on of oyentesKbs) on(kbs);
      porDirectorioKb = viaDirectory(kbs, kb);
      aplicarLectura();
      const titulo = usableKbTitle(kbs.find((k) => k.kb_id === kb)?.title, kb);
      if (titulo === undefined || titulo === tituloKb) return;
      tituloKb = titulo;
      ponerNombreKb();
      pintarCabecera(actual);
    },
  });
  // Una lectura de esta pestaña volvió sin sesión: se mira otra vez, sin esperar a la lista de KB.
  onNoSession(() => {
    clienteSesion.checkAgain();
  });
  // El buzón, de cada estado de dentro (un corte no lo borra: altaDeEstado).
  const barra = clienteSesion.alEstado;
  const tomarAlta = (e: Estado) => {
    const a = altaDeEstado(e);
    if (a !== undefined) contactoAcceso = a.contacto;
  };
  clienteSesion.alEstado = (e) => {
    barra(e);
    tomarAlta(e);
  };
  if (clienteSesion.estado !== undefined) tomarAlta(clienteSesion.estado);
  // La clave para editar, en el SharedWorker (clave-barra.ts): solo donde el editor firma, y no a quien
  // solo lee.
  clienteClave = new ClienteClave(trabajador.port);
  clave = montarClave(porId("zona-sesion"), clienteClave, enlace(parametros, { vista: "clave" }));
  // Tras la barra de la clave (montarClave pone alEstado): si la huella vinculada cambia, a quien la oye.
  const pintarBarraClave = clienteClave.alEstado;
  clienteClave.alEstado = (e) => {
    pintarBarraClave(e);
    if (e.vinculada === yoDicho) return;
    yoDicho = e.vinculada;
    for (const f of oyentesYo) f();
  };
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

// La columna izquierda (columna-izquierda.ts): el explorador con el índice vivo de la KB, filtrado.
let indice: readonly NodoDelIndice[] | undefined;
/** Los títulos de las páginas, con el último de las que ya no están (cabecera.ts, rememberTitles). */
const titulosVistos = new Map<string, string>();
const suscritos = new Set<(nodos: readonly NodoDelIndice[]) => void>();
let actual: Ruta = inicial;
const izquierda = mountLeftColumn({
  hrefOf: (nodo) => enlacePagina(parametros, nodo),
  reviewHref: enlace(parametros, { vista: "revisiones" }),
  // La búsqueda: por la sesión, o por HTTP para quien no la tiene (buscar.ts, searchReader).
  read: searchReader({
    kb,
    readOnly: () => soloLectura,
    publishedOnly: () => publishedViewOnly,
    session: (metodo, params) => cliente.leer(metodo, params),
  }),
});
/**
 * «Novedades» (novedades.ts): las propiedades de la portada (de la lista publicada o de trabajo, o de
 * kb/query.get por la sesión) y las páginas que hay ahora (id → título), de la última lista.
 */
let propiedadesPortada: Record<string, string> | undefined;
let paginasAhora: ReadonlyMap<string, string> = new Map();
function pintarNovedades(): void {
  const n = newsLink(propiedadesPortada, paginasAhora);
  cabecera.setNews(n === null ? null : { href: enlacePagina(parametros, n.id), title: n.titulo });
}
cliente.alIndice = (nodos) => {
  indice = nodos;
  rememberTitles(titulosVistos, nodos);
  // En una KB de solo lectura, el explorador es de la lista leída por HTTP (la misma para quien es
  // miembro y para quien no): la de la sesión, si la hay, no la sustituye.
  if (!soloLectura) {
    paginasAhora = new Map(nodos.map((n) => [n.id, n.titulo]));
    pintarNovedades();
    izquierda.explorer.show(nodos);
    // Lo de la sesión sustituye a la lista publicada, si la tenía.
    rellenoPublicado.forget();
  }
  // El nombre de la vista (el título del nodo) sale del índice: llega después de pintarla.
  pintarCabecera(actual);
  for (const f of suscritos) f(nodos);
};
/** Lo que el índice dice mientras la lista no llega (vista-indice.ts, waitingNotice). */
let estadoLista: ListState = { estado: cliente.estado.estado };
const suscritosLista = new Set<(s: ListState) => void>();
const avisarLista = (s: ListState) => {
  estadoLista = s;
  for (const f of suscritosLista) f(s);
};
cliente.alFallarIndice = (motivo) => {
  avisarLista({
    estado: estadoLista.estado,
    ...(estadoLista.detalle === undefined ? {} : { detalle: estadoLista.detalle }),
    ...(motivo === undefined ? {} : { failure: motivo }),
  });
};
const alEstadoLista = (f: (s: ListState) => void): (() => void) => {
  suscritosLista.add(f);
  f(estadoLista);
  return () => {
    suscritosLista.delete(f);
  };
};
let estadoAntes: string | undefined;
/** La sesión volvió de estar terminada: al estar en línea, las KB otra vez (la pertenencia cambió). */
let volvioDeBloqueo = false;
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
/** MAE dijo published_view_only al unirse (motivo «solo-publicada»). */
let soloPublicadaMae = false;
/** Quien entró lee esta KB por un grupo del directorio (MAE; directory-reader.ts). */
let porDirectorioKb = false;
/**
 * La KB, retirada por su operador (retirada.ts): lo dijo MAE (kb_withdrawn) a una lectura o a
 * kb/join. Desde entonces, toda vista es la página fija; al recargar, se pregunta otra vez.
 */
let kbRetirada = false;
/** Si la vista montada es la publicada (vista-publicada.ts): ella misma dice qué se lee. */
let vistaPublicada = false;
/** El explorador de quien solo lee: de la lista publicada (explorador-publicado.ts). */
const rellenoPublicado = publishedFill<{
  nodes: Pick<FilaPublicada, "node_id" | "title" | "tags" | "properties">[];
  entera: boolean;
}>({
  // En una KB de solo lectura, la copia de trabajo (solo-lectura.ts); si no, la versión publicada.
  list: (k) => (soloLectura ? listaTrabajoDe(k, undefined) : listaDe(k, undefined)),
  wanted: (k) => (publishedViewOnly || soloLectura) && k === kb,
  fill: (_k, { nodes, entera }) => {
    const paginas = nodes.map(paginaPublicada);
    rememberTitles(titulosVistos, paginas);
    // La portada viene en la lista, con sus propiedades: «Novedades» sin otra lectura.
    paginasAhora = new Map(nodes.map((n) => [n.node_id, n.title]));
    propiedadesPortada = nodes.find((n) => n.node_id === portadaId)?.properties;
    pintarNovedades();
    izquierda.explorer.show(paginas);
    izquierda.explorer.links({
      edges: nodes.flatMap((n) => propertyEdges(n.node_id, n.properties)),
      edges_truncated: !entera,
    });
    pintarCabecera(actual);
  },
});
function renderPublishedViewNotice(): void {
  const previous = document.getElementById("published-view-notice");
  if (!publishedViewOnly || vistaPublicada) {
    previous?.remove();
    return;
  }
  if (previous) return;
  const tv = PUBLISHED_VIEW_TEXT[uiLanguage()];
  // Las páginas y el índice se leen aquí, en su vista publicada: el camino a ellos. (El lector del
  // demonio no sirve una KB con revisión todavía: llevar allí era llevar a un «no existe».)
  elVista.prepend(
    buildTopNotice(document, {
      id: "published-view-notice",
      heading: { id: "h-published-view", text: tv.heading },
      text: tv.text,
      items: [{ href: enlace(parametros, { vista: "indice" }), text: tv.read }],
    }),
  );
}
let sinClaveVinculada = false;
/**
 * La clave sola (auto-key.ts, autoKeyAllowed): lo que decidió la regla con lo que reunió esta KB, o
 * undefined mientras no lo ha reunido. Se reúne una vez, al hacer falta (el aviso de la cuenta).
 */
let claveSolaPermitida: boolean | undefined;
let claveSolaReuniendo = false;
function reunirClaveSola(): void {
  if (claveSolaReuniendo || !sesionServidor) return;
  claveSolaReuniendo = true;
  void gatherAutoKeyFacts(kb, {
    kbs: () => firstValue(conMisKbs),
    caps: (k) => capabilitiesForAutoKey(k),
    signs: (k) => signsInKb(k),
  }).then((f) => {
    claveSolaPermitida = autoKeyAllowed(f, kb);
    pintarAvisoCuenta();
  });
}
/** Lo que decide qué se lee y qué aviso se pone (directory-reader.ts). */
const lectura = (): ReadAccess => ({
  publishedOnlyByMae: soloPublicadaMae,
  noKey: sinClaveVinculada,
  viaDirectory: porDirectorioKb,
  readOnly: soloLectura,
});
/** Con lo que se sabe ahora: la versión publicada o no (y se vuelve a pintar si cambia), y los avisos. */
function aplicarLectura(): void {
  const antes = publishedViewOnly;
  publishedViewOnly = readsPublishedOnly(lectura());
  // Al saberse (tras kb/join o la lista de KB), la vista de ahora se vuelve a montar: el índice y las
  // páginas, en su vista publicada.
  if (antes !== publishedViewOnly) {
    pintar(actual);
    pintarAvisos();
  }
  pintarAvisoCuenta();
  renderPublishedViewNotice();
}
function pintarAvisoCuenta(): void {
  const viejo = document.getElementById("preparar-cuenta");
  // No en una KB de solo lectura que ya se sabe (no hay nada que firmar) ni a quien la lee por el
  // directorio: vincular una clave no le daría nada que no lea ya (directory-reader.ts). A
  // quien aún no tiene clave MAE no le dice si es de solo lectura: la clave sola decide por la firma
  // (auto-key.ts, autoKeyAllowed).
  if (!showsKeyNotice(lectura())) {
    viejo?.remove();
    return;
  }
  // La clave sola (auto-key.ts; ADR-0017, enmienda del 2026-12-14): en lugar del aviso, a la página de
  // la clave, que la crea y vuelve aquí. Solo sabiendo ya la lista de KB (a quien lee por un grupo nunca
  // se le crea) y las capacidades; una vez por pestaña y KB: si vuelve sin ella, el aviso.
  reunirClaveSola();
  const accion = accountNoticeAction({ notice: true, allowed: claveSolaPermitida }, () =>
    claimAutoAttempt(() => sessionStorage, kb),
  );
  if (accion === "redirect") {
    location.replace(withAuto(enlaceClaveDesde(parametros, actual)));
    return;
  }
  if (viejo) return;
  elVista.prepend(
    buildTopNotice(document, {
      id: "preparar-cuenta",
      heading: { id: "h-preparar-cuenta", text: TEXTOS_CUENTA.titulo },
      text: TEXTOS_CUENTA.porque,
      items: [{ href: enlaceClaveDesde(parametros, actual), text: TEXTOS_CUENTA.ir }],
    }),
  );
}
// «Tu clave está lista» (ADR-0017, enmienda del 2026-12-04): al volver de crearla (?clave-nueva=1,
// que se quita de la dirección en seguida), un aviso que se cierra, con la copia (opcional) a mano.
let claveNueva = new URLSearchParams(location.search).has(CLAVE_NUEVA);
if (claveNueva) {
  const u = new URL(location.href);
  u.searchParams.delete(CLAVE_NUEVA);
  history.replaceState(history.state, "", `${u.pathname}${u.search}${u.hash}`);
}
function pintarAvisoClaveNueva(): void {
  const viejo = document.getElementById("clave-nueva");
  if (!claveNueva) {
    viejo?.remove();
    return;
  }
  if (viejo) return;
  elVista.prepend(
    buildTopNotice(document, {
      id: "clave-nueva",
      heading: { id: "h-clave-nueva", text: TEXTOS_CUENTA.listaTitulo },
      text: TEXTOS_CUENTA.listaTexto,
      items: [
        { href: enlaceClaveDesde(parametros, actual), text: TEXTOS_CUENTA.listaCopia },
        " ",
        {
          text: TEXTOS_CUENTA.listaCerrar,
          onClick: () => {
            claveNueva = false;
            pintarAvisoClaveNueva();
            elVista.focus({ preventScroll: true });
          },
        },
      ],
    }),
  );
}
/**
 * El estado de la cabecera: el de la sesión del editor; en una KB de solo lectura, «Solo lectura» (no
 * hay nada que guardar, y una negativa del editor no dice nada de lo que se lee).
 */
function pintarEstado(estado: string, detalle?: string, motivo?: Motivo): void {
  if (soloLectura) cabecera.paintStatus(ESTADO_SOLO_LECTURA, undefined, false);
  else cabecera.paintStatus(estado, detalle, hayPendiente, motivo);
}
/**
 * La sesión de quien estaba leyendo o editando terminó: un aviso encima de la página, que no se va al
 * desplazarla, con el botón para entrar y volver aquí. Sin él, quien no deja la pestaña seguiría ante
 * una página que ya no se pone al día (la cabecera sola es fácil de no ver).
 */
let sessionEnded: { signIn: () => void } | undefined;
function renderSessionEnded(): void {
  const old = document.getElementById("session-ended");
  if (sessionEnded === undefined) {
    old?.remove();
    return;
  }
  if (old) return;
  const t = CONTROLS_TEXT[uiLanguage()].session;
  elVista.prepend(
    buildTopNotice(document, {
      id: "session-ended",
      role: "alert",
      heading: { text: t.endedNotice.title },
      text: t.endedNotice.text,
      items: [{ text: t.signIn, className: "boton-enlace", onClick: sessionEnded.signIn }],
    }),
  );
}
/**
 * The KB answered not_member, or kept the join waiting (no-access.ts): its sentence and «try again», which also happens when the
 * tab is seen again. Not in a read-only KB (the editor's refusal says nothing about what is read). With
 * changes unsent there is no retry: a new session would lose them (Despachador.reconectar).
 */
const noAccess = () => !soloLectura && isNoAccess(cliente.estado.motivo);
function renderNoAccessNotice(): void {
  const old = document.getElementById("no-access-notice");
  if (!noAccess()) {
    old?.remove();
    return;
  }
  const t = NO_ACCESS[uiLanguage()];
  const sentence = noAccessSentence(cliente.estado.motivo, uiLanguage());
  const notice =
    old ??
    buildTopNotice(document, {
      id: "no-access-notice",
      role: "alert",
      items: [
        {
          text: t.retry,
          className: "boton-enlace",
          onClick: () => {
            cliente.retryAccess();
          },
        },
      ],
    });
  if (old === null) elVista.prepend(notice);
  // The sentence of the state it is in now (no access, or a join waiting): it can change in place.
  const p = notice.querySelector("p");
  if (p && p.textContent !== sentence) p.textContent = sentence;
  const button = notice.querySelector("button");
  if (button) button.hidden = hayPendiente;
}
onTabSeen(document, window, () => {
  if (noAccess()) cliente.retryAccess();
});
/** Los avisos de arriba del centro, otra vez tras pintar una vista. */
function pintarAvisos(): void {
  renderNoAccessNotice();
  pintarAvisoCuenta();
  pintarAvisoClaveNueva();
  renderPublishedViewNotice();
  renderSessionEnded();
  pintarGuardarCopia();
}
// «Guardado hace …» (como un documento compartido): desde la última vez que lo escrito llegó (lo
// pendiente pasó a nada con la conexión en línea); se vuelve a decir cada CADA_GUARDADO_MS.
const elGuardado = porId("guardado");
let ultimoGuardado: number | undefined;
let estadoGuardado: { estado: string; pendiente: boolean; fallo: boolean } = {
  estado: "",
  pendiente: false,
  fallo: false,
};
const pintarGuardado = () => {
  const al = estadoGuardado.estado === "en-linea" && !estadoGuardado.pendiente;
  elGuardado.textContent =
    al && ultimoGuardado !== undefined ? guardadoHace(Date.now() - ultimoGuardado) : "";
};
setInterval(pintarGuardado, CADA_GUARDADO_MS);
/** Sin conexión, parado o sin poder guardar, con algo sin mandar: «Guardar una copia» en la vista. */
function pintarGuardarCopia(): void {
  const copia = document.getElementById("guardar-copia");
  if (copia)
    copia.hidden = !(
      estadoGuardado.pendiente &&
      (estadoGuardado.fallo ||
        (estadoGuardado.estado !== "en-linea" && estadoGuardado.estado !== "sincronizando"))
    );
}
/** La sesión con MAE para las vistas que leen al abrirse (sesion-lista.ts). */
const sesion = new SessionGate(cliente.estado);
/**
 * Las propiedades de la portada por la sesión (la lista de la sesión no las trae): al tener sesión, y
 * otra vez al volver de una sesión terminada. Sin portada, o si falla, sin «Novedades».
 */
const leerPortada = () => {
  sesion.once(() => {
    if (publishedViewOnly || soloLectura) return;
    cliente.leer("kb/query.get", { node_id: portadaId }).then(
      (r) => {
        if (publishedViewOnly || soloLectura) return;
        propiedadesPortada = propertiesOf(r);
        pintarNovedades();
      },
      () => undefined,
    );
  });
};
leerPortada();
cliente.alCambiarEstado = (e) => {
  sesion.update(e);
  avisarLista({
    estado: e.estado,
    ...(e.detalle === undefined ? {} : { detalle: e.detalle }),
    ...(estadoLista.failure === undefined ? {} : { failure: estadoLista.failure }),
  });
  sinClaveVinculada = e.motivo === "sin-vincular";
  if (e.motivo === "retirada") marcarRetirada();
  soloPublicadaMae = e.motivo === "solo-publicada";
  aplicarLectura();
  const pendienteAntes = estadoGuardado.pendiente;
  const guardadoAntes = estadoGuardado.estado === "en-linea" && !pendienteAntes;
  const fallo = e.motivo === "reintentando" || e.motivo === "sin-guardar";
  estadoGuardado = { estado: e.estado, pendiente: e.pendiente === true, fallo };
  // «Todo guardado» otra vez (también si lo pendiente se confirmó aún «sincronizando»).
  if (!guardadoAntes && e.estado === "en-linea" && e.pendiente !== true)
    for (const f of oyentesGuardado) f();
  if (e.estado === "en-linea" && e.pendiente !== true && pendienteAntes)
    ultimoGuardado = Date.now();
  pintarGuardado();
  pintarGuardarCopia();
  // La conexión vuelve: las KB, otra vez (la pertenencia pudo cambiar mientras).
  if (e.estado === "en-linea" && (estadoAntes === "sin-conexion" || volvioDeBloqueo))
    barraSesion?.refrescarKbs();
  if (e.estado === "en-linea") volvioDeBloqueo = false;
  // La sesión terminada vuelve (Despachador.reconectar: se vinculó la clave, o llegó el alta en la
  // KB): la vista se monta otra vez con el proveedor nuevo, sin cerrar la pestaña.
  const reanudada =
    estadoAntes === "bloqueado" && e.estado !== "bloqueado" && e.estado !== "cerrado";
  estadoAntes = e.estado;
  if (reanudada) {
    leerPortada();
    volvioDeBloqueo = true;
    pintar(actual);
    pintarAvisos();
  }
  hayPendiente = e.pendiente === true;
  renderNoAccessNotice();
  pintarEstado(e.estado, e.detalle, e.motivo);
  // La sesión terminó (ya no es miembro, otro con su identidad…): la lista ya no vale.
  if (e.estado === "bloqueado" || e.estado === "cerrado") {
    indice = undefined;
    izquierda.explorer.stale(leftText().listStale);
    // Quien solo lee está siempre «bloqueado» (la sesión no le da el borrador): su explorador no sale
    // de la sesión sino de la lista publicada, así que se vuelve a llenar (de la que ya se leyó).
    rellenoPublicado.forget();
    if (vistaPublicada) explorarPublicada();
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

const pintarCabecera = (r: Ruta) => {
  const nombre = viewName(r, (id) => titulosVistos.get(id));
  document.title = tabTitle(nombre, tituloKb);
  cabecera.paintRoute(r, nombre);
  // «Ver»: lo mismo en el lector, si hay uno configurado.
  const aVer = enlaceLector(baseLector(), kb, r.vista === "nodo" ? r.nodo : undefined);
  // Quien solo lee la versión publicada ya la lee aquí: el lector del demonio no sirve una KB con
  // revisión.
  cabecera.setView(r.vista === "revisiones" || publishedViewOnly || soloLectura ? null : aVer);
  izquierda.explorer.current(r.vista === "nodo" ? r.nodo : undefined);
  pintarMigas(r);
};

/**
 * Las migas de una página, como las de Quartz: la portada y sus carpetas (:PART_OF:), de arriba abajo,
 * cada una su enlace. Su línea está siempre (estilos-pagina.css): llegan con la lectura del grafo, y al
 * llegar no bajan el título (ni «Editar»).
 */
const pintarMigas = (r: Ruta) => {
  const nav = elVista.querySelector<HTMLElement>("#migas");
  if (nav === null) return;
  const carpetas =
    r.vista === "nodo"
      ? trailWithHome(r.nodo, izquierda.explorer.trail(r.nodo), indice, portadaId)
      : [];
  nav.setAttribute("aria-label", leftText().trailLabel);
  nav.replaceChildren(
    ...carpetas.flatMap((p, i) => {
      const a = document.createElement("a");
      a.href = enlacePagina(parametros, p.id);
      const t = document.createElement("bdi");
      t.textContent = p.titulo;
      a.append(t);
      if (i === 0) return [a];
      // El separador, solo a la vista: no es parte del nombre del enlace.
      const sep = document.createElement("span");
      sep.className = "migas-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "❯";
      return [sep, a];
    }),
  );
};

let desmontar: () => void = () => undefined;
/** La columna derecha de las páginas y del índice (vista-derecha.ts): la misma, con su grafo, de una a otra. */
const derecha = new RightColumnSlot(
  () =>
    new RightColumn({
      client: cliente,
      onIndex: alIndice,
      whenSession: (read) => sesion.once(read),
      nodeHref: (nodo) => enlacePagina(parametros, nodo),
      go: irA,
      // Las carpetas del grafo, las del explorador (su tipo; sin él, «Other pages» si hay otras).
      grouping: {
        folderOf: (n) => folderOf(n, leftText().kinds),
        otherFolder: leftText().otherPages,
      },
      // Las carpetas del explorador (:PART_OF:) salen de la misma lectura que el grafo: una sola.
      onGraphAnswer: (answer) => {
        izquierda.explorer.links(answer);
        pintarCabecera(actual);
      },
    }),
  () => ({ column: elDerecha, frame: elMarco, fold: porId("plegar-der") }),
);
/** La columna de quien lee (columna-lector.ts): el índice de la página y, de solo lectura, su grafo. */
let lectora: ColumnaLector | undefined;
/** Con qué soloLectura se hizo `lectora`: su fuente del grafo sale de ahí (fuenteDelGrafo). */
let lectoraSoloLectura = false;
const columnaLectora = (): ColumnaLector => {
  // Las capacidades pueden llegar tras pintar (quien lee por el directorio sin clave: primero se ve como
  // solo lo publicado): con otro soloLectura, la columna se hace otra vez, con su fuente.
  if (lectora !== undefined && lectoraSoloLectura !== soloLectura) soltarLectora();
  lectoraSoloLectura = soloLectura;
  return (lectora ??= new ColumnaLector({
    kb,
    fuente: fuenteDelGrafo(soloLectura),
    lista: () => (soloLectura ? listaTrabajoDe(kb, undefined) : listaDe(kb, undefined)),
    visible: (si) => {
      elMarco.toggleAttribute("data-sin-derecha", !si);
      porId("plegar-der").hidden = !si;
    },
    nodeHref: (nodo) => enlacePagina(parametros, nodo),
    go: irA,
    grouping: {
      folderOf: (n) => folderOf(n, leftText().kinds),
      otherFolder: leftText().otherPages,
    },
  }));
};
function soltarLectora(): void {
  lectora?.destroy();
  lectora = undefined;
}
porId("titulo-panel").textContent = RIGHT_TEXT[uiLanguage()].panelTitle;
porId("saltar").textContent = HEADER_TEXT[uiLanguage()].skipToContent;

const plantilla = (id: string): DocumentFragment =>
  (porId(id) as HTMLTemplateElement).content.cloneNode(true) as DocumentFragment;

const lista = (estado: "1" | "error") => {
  document.body.dataset["listo"] = estado;
};

/** Lo dijo MAE: la KB está retirada. Una vez; la vista de ahora pasa a la página fija. */
function marcarRetirada(): void {
  if (kbRetirada) return;
  kbRetirada = true;
  pintar(actual);
}

/**
 * Quien solo lee una KB con revisión (MAE ADR-113 enmienda 5): el índice y las páginas, de su vista
 * publicada (vista-publicada.ts). La columna derecha, la de quien lee (columna-lector.ts): el índice de
 * la página; el grafo y los retroenlaces, solo de una KB de solo lectura.
 */
/** La revisión que pide una dirección (?revision=…): se lee su texto congelado. */
function revisionDe(u: { search: string }): string | undefined {
  const v = new URLSearchParams(u.search).get("revision")?.trim();
  return v === undefined || v === "" ? undefined : v;
}
/** La revisión de la página que se pintó (otra en la misma página es otra vista). */
let revisionPintada: string | undefined;

function pintarPublicada(r: Extract<Ruta, { vista: "nodo" | "indice" }>): void {
  derecha.drop();
  porId("titulo-panel").textContent =
    r.vista === "indice"
      ? RIGHT_TEXT[uiLanguage()].panelTitleIndex
      : RIGHT_TEXT[uiLanguage()].panelTitle;
  explorarPublicada();
  let columna: VistaColumna | undefined;
  // Tras montar la vista: el índice de solo lectura vuelve a pedir la lista, y así se comparte.
  const conColumna = (desmontarVista: () => void) => {
    columna = columnaLectora().mostrar(
      elDerecha,
      plantilla(r.vista === "indice" ? "t-indice-der" : "t-nodo-der"),
      r.vista === "nodo" ? r.nodo : undefined,
    );
    desmontar = () => {
      desmontarVista();
      columna?.soltar();
    };
  };
  const comun = {
    kb,
    hrefDe: (nodo: string, revision?: string) =>
      revision === undefined
        ? enlacePagina(parametros, nodo)
        : enlaceDeRevision(parametros, nodo, revision),
    alListo: () => {
      lista("1");
    },
    alRetirada: () => {
      marcarRetirada();
    },
    // Un enlace a un apartado: en el explorador, la página que lo tiene.
    alPagina: (nodo: string) => {
      izquierda.explorer.current(nodo);
      columna?.pagina(nodo);
    },
    alTexto: (cuerpo: string, ir: (n: number) => void) => {
      columna?.texto(cuerpo, ir);
    },
  };
  // El índice de una etiqueta (?etiqueta=…), como el de trabajo: sus páginas y el camino al entero.
  const etiqueta = r.vista === "indice" ? etiquetaDe(location) : undefined;
  etiquetaPintada = etiqueta;
  const deEtiqueta = tagParams(etiqueta, enlace(parametros, { vista: "indice" }));
  // Una KB de solo lectura: su copia de trabajo, por HTTP (vista-solo-lectura.ts), para todos.
  if (soloLectura) {
    const deTrabajo = {
      kb,
      hrefDe: (nodo: string) => enlacePagina(parametros, nodo),
      alListo: comun.alListo,
      alPagina: comun.alPagina,
      alTexto: comun.alTexto,
      alRetirada: comun.alRetirada,
      portada: portadaId,
    };
    conColumna(
      r.vista === "indice"
        ? montarIndiceSoloLectura(elVista, { ...deTrabajo, ...deEtiqueta })
        : montarPaginaSoloLectura(elVista, {
            ...deTrabajo,
            nodo: r.nodo,
            componer: (entrada) => elMaeOrg().componer(entrada),
            // Los enlaces a otras KB: solo a las que quien lee tiene en su lista.
            readableKbs: () =>
              misKbs === undefined ? undefined : new Set(misKbs.map((k) => k.kb_id)),
          }),
    );
    return;
  }
  if (r.vista === "indice") {
    conColumna(montarIndicePublicado(elVista, { ...comun, ...deEtiqueta }));
    return;
  }
  const revision = revisionDe(location);
  revisionPintada = revision;
  const desmontarPagina = montarPaginaPublicada(elVista, {
    ...comun,
    nodo: r.nodo,
    portada: portadaId,
    ...(revision === undefined ? {} : { revision }),
    componer: (entrada) => elMaeOrg().componer(entrada),
    // Los enlaces a otras KB: solo a las que quien lee tiene en su lista.
    readableKbs: () => (misKbs === undefined ? undefined : new Set(misKbs.map((k) => k.kb_id))),
  });
  conColumna(desmontarPagina);
}

/**
 * El explorador de quien solo lee la versión publicada: la lista de lo que está en vigor (la misma que el
 * índice), con sus carpetas de :PART_OF: del texto aprobado. La lista de trabajo no se le da (MAE).
 */
function explorarPublicada(): void {
  rellenoPublicado.request(kb);
}

/** Monta la vista de `r` en <main>, desmontando la de antes. */
function pintar(r: Ruta): void {
  desmontar();
  desmontar = () => undefined;
  delete document.body.dataset["listo"];
  actual = r;
  revisionPintada = r.vista === "nodo" ? revisionDe(location) : undefined;
  enlazarClave(r);
  pintarCabecera(r);
  if (kbRetirada) {
    vistaPublicada = false;
    soltarLectora();
    derecha.hide();
    elVista.replaceChildren(paginaRetirada(document, uiLanguage()));
    lista("1");
    return;
  }
  vistaPublicada =
    (publishedViewOnly || soloLectura) && (r.vista === "nodo" || r.vista === "indice");
  if (vistaPublicada && (r.vista === "nodo" || r.vista === "indice")) {
    pintarPublicada(r);
    return;
  }
  soltarLectora();
  // Quien edita, con ?revision=: el texto congelado de esa revisión, de solo lectura, nunca la copia de
  // trabajo. El explorador sigue siendo el suyo; la columna derecha (de la copia de trabajo), fuera.
  if (r.vista === "nodo" && revisionPintada !== undefined) {
    derecha.hide();
    desmontar = montarPaginaPublicada(elVista, {
      kb,
      nodo: r.nodo,
      revision: revisionPintada,
      desdeElEditor: true,
      portada: portadaId,
      hrefDe: (nodo, revision) =>
        revision === undefined
          ? enlacePagina(parametros, nodo)
          : enlaceDeRevision(parametros, nodo, revision),
      componer: (entrada) => elMaeOrg().componer(entrada),
      readableKbs: () => (misKbs === undefined ? undefined : new Set(misKbs.map((k) => k.kb_id))),
      alListo: () => {
        lista("1");
      },
      alRetirada: () => {
        marcarRetirada();
      },
    });
    return;
  }
  // La columna derecha es de la vista de un nodo y del índice (su grafo): en las demás, vacía y fuera.
  elDerecha.replaceChildren();
  const conDerecha = r.vista === "nodo" || r.vista === "indice";
  elMarco.toggleAttribute("data-sin-derecha", !conDerecha);
  porId("plegar-der").hidden = !conDerecha;
  porId("titulo-panel").textContent =
    r.vista === "indice"
      ? RIGHT_TEXT[uiLanguage()].panelTitleIndex
      : RIGHT_TEXT[uiLanguage()].panelTitle;
  if (r.vista === "nodo") {
    elVista.replaceChildren(plantilla("t-nodo"));
    elDerecha.replaceChildren(plantilla("t-nodo-der"));
    ponerIconos(elVista);
    pintarMigas(r);
    barraConTeclado(porId("barra"));
    const soltarDerecha = derecha.get().show(elDerecha, r.nodo);
    const desmontarNodo = montarNodo(
      { centro: elVista, derecha: elDerecha },
      {
        cliente,
        maeOrg: elMaeOrg,
        alIndice,
        turno,
        lista,
        indice: enlace(parametros, { vista: "indice" }),
        borrada: avisarBorrada,
        kb,
        revisiones: enlace(parametros, { vista: "revisiones" }),
        plantas: enlace(parametros, { vista: "plantas" }),
        // Sin la consulta: un href con «?» no pasa la lista cerrada de mae-org; la pone el clic.
        paginaHref: (nodo) => enlacePagina({ ...parametros, consulta: "" }, nodo),
        yo: () => clienteClave?.estado?.vinculada,
        alGuardado: (f) => {
          oyentesGuardado.add(f);
          return () => oyentesGuardado.delete(f);
        },
        alCambiarYo: (f) => {
          oyentesYo.add(f);
          return () => oyentesYo.delete(f);
        },
      },
      r.nodo,
    );
    desmontar = () => {
      desmontarNodo();
      soltarDerecha();
    };
    return;
  }
  if (r.vista !== "indice") {
    // Fuera de las páginas y del índice, la columna derecha (y su grafo) se va.
    derecha.drop();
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
      () => requestDerivedModel(kb),
      (read) => sesion.settled(read),
      (otra) => titulosKbs.get(otra),
      // Sin mapa en esta KB: la que lo tiene, entre las demás de quien lee (plantas-otra-kb.ts).
      {
        current: kb,
        otherKbs: (on) =>
          conMisKbs((kbs) => {
            on(otherKbsFor(kbs, kb));
          }),
        probe: (otra) => requestDerivedModel(otra),
        floorsHref: (otra) => enlace({ ...parametros, kb: otra }, { vista: "plantas" }),
        go: (otra) => {
          location.replace(enlace({ ...parametros, kb: otra }, { vista: "plantas" }));
        },
        local: storageOrNone(() => localStorage),
        session: storageOrNone(() => sessionStorage),
      },
    );
    return;
  }
  if (r.vista === "revisiones") {
    elVista.replaceChildren(plantilla("t-revisiones"));
    const raiz = porId("revision");
    const pendientes = montarRevision(raiz, {
      kb,
      contacto,
      leer: (m, p) => cliente.leer(m, p),
      leerPolitica: true,
      hrefRevision: (nodo, revision) => enlaceDeRevision(parametros, nodo, revision),
    });
    const listaMaestra = montarListaMaestra(raiz, { kb, contacto });
    const historia = montarHistoria(raiz, { kb, contacto });
    // La política de la KB: solo al propietario, y leída solo cuando la pide (papel-kb.ts).
    const politica = montarPolitica(raiz, { kb, contacto });
    seccionPolitica = politica;
    politica.show(policyShown(sesionServidor, propietario));
    desmontar = () => {
      pendientes.desmontar();
      listaMaestra.desmontar();
      historia.desmontar();
      politica.desmontar();
      seccionPolitica = undefined;
    };
    lista("1");
    return;
  }
  elVista.replaceChildren(plantilla("t-indice"));
  elDerecha.replaceChildren(plantilla("t-indice-der"));
  const soltarDerecha = derecha.get().show(elDerecha, undefined);
  // El centro del índice (vista-indice.ts): sus páginas, con el filtro de la columna (en el teléfono la
  // columna es un cajón cerrado: sin esto, el índice no enseñaba ninguna).
  const etiqueta = etiquetaDe(location);
  etiquetaPintada = etiqueta;
  const desmontarIndice = mountIndexView(elVista, {
    ...(etiqueta !== undefined ? { tag: etiqueta } : {}),
    allHref: enlace(parametros, { vista: "indice" }),
    onIndex: alIndice,
    onListState: alEstadoLista,
    filter: izquierda.filter,
    hrefOf: (nodo) => enlacePagina(parametros, nodo),
    text: leftText(),
    ready: () => {
      lista("1");
    },
  });
  // La papelera, tras las páginas (papelera.ts); no en la página de una etiqueta ni donde no se escribe.
  const hoja = elVista.querySelector("article");
  const desmontarPapelera =
    etiqueta === undefined && !soloLectura && hoja
      ? montarPapelera(hoja, {
          onIndex: alIndice,
          leer: (metodo, params) => cliente.leer(metodo, params),
          restaurar: (id, titulo) => cliente.renombrarEnLista(id, titulo),
          puede: () => puedeEscribir() !== false,
          negativa: (e) => textoDeNegativaPagina(e),
          text: CONTROLS_TEXT[uiLanguage()].bin,
        })
      : undefined;
  desmontar = () => {
    desmontarPapelera?.();
    desmontarIndice();
    soltarDerecha();
  };
}

/** La clave de una ruta: dos rutas con la misma son la misma vista (no se vuelve a montar). */
/** La etiqueta del índice que se pintó (para saber si otra dirección es otra página). */
let etiquetaPintada: string | undefined;
const claveDe = (r: Ruta) => (r.vista === "nodo" ? `nodo/${r.nodo}` : r.vista);

pintar(inicial);
pintarAvisos();
// «Plantas» (la cabecera y el menú de la KB), solo si lleva a un mapa: aquí o en otra KB de quien lee
// (plantas-enlace.ts, #12). Con la sesión del servidor, escondido hasta saberlo, para que aparezca y no
// desaparezca bajo el puntero; sin ella (desarrollo), como siempre.
// data-plantas: «pendiente» y «no», escondido (estilos.css); «si», a la vista.
const showFloorsLink = (si: boolean) => {
  document.documentElement.dataset["plantas"] = si ? "si" : "no";
};
if (sesionServidor) document.documentElement.dataset["plantas"] = "pendiente";
// ¿Es una KB de solo lectura, y cuál es su portada? Lo dice el demonio a quien pide (por la pasarela,
// con la sesión). Hasta que contesta, la app es la de siempre; si es de solo lectura, el índice y las
// páginas pasan a leerse de la copia de trabajo, y se deja de enseñar lo que escribe. Con otra portada
// (home_node), lo que sale de ella se vuelve a leer. Un fallo, o cualquier otra respuesta: nada cambia.
if (sesionServidor)
  void llamarCapacidades(kb).then((c) => {
    if (c.floorMap !== false) showFloorsLink(true);
    else {
      // Con la primera lista de KB, una vez.
      let asked = false;
      let soltar: (() => unknown) | undefined = undefined;
      soltar = conMisKbs((kbs) => {
        if (asked) return;
        asked = true;
        // Después: conMisKbs puede llamar antes de devolver cómo soltarlo.
        queueMicrotask(() => soltar?.());
        void floorsLinkShown({
          current: kb,
          here: c.floorMap,
          // La página del mapa, como la lee la vista: por /ws, solo con sesión con MAE.
          mapPage: () =>
            new Promise<boolean | null>((resolve) => {
              sesion.settled((conSesion) => {
                if (!conSesion) {
                  resolve(false);
                  return;
                }
                cliente.leer("kb/query.get", { node_id: FLOOR_MODEL_NODE }).then(
                  () => {
                    resolve(true);
                  },
                  (e: unknown) => {
                    resolve(e instanceof ErrorDeLectura && e.kind === NO_PAGE ? false : null);
                  },
                );
              });
            }),
          others: otherKbsFor(kbs, kb),
          floorMap: (otra) => llamarCapacidades(otra).then((o) => o.floorMap),
          local: storageOrNone(() => localStorage),
          session: storageOrNone(() => sessionStorage),
        }).then((si) => {
          if (si !== undefined) showFloorsLink(si);
        });
      });
    }
    const otraPortada = c.portada !== null && c.portada !== portadaId;
    const aSoloLectura = c.soloLectura && !soloLectura;
    const repintar = queRepintar({ otraPortada, aSoloLectura, vistaDeLectura: vistaPublicada });
    if (repintar === "nada") return;
    if (c.portada !== null && otraPortada) {
      portadaId = c.portada;
      propiedadesPortada = undefined;
      izquierda.explorer.home(portadaId);
    }
    if (aSoloLectura) {
      soloLectura = true;
      // De solo lectura, se lee la copia de trabajo, también quien la lee por el directorio.
      publishedViewOnly = readsPublishedOnly(lectura());
      pintarNuevaPagina();
      clave?.setWrites(false);
      pintarEstado(cliente.estado.estado, cliente.estado.detalle, cliente.estado.motivo);
    }
    rellenoPublicado.forget();
    if (otraPortada && !(publishedViewOnly || soloLectura)) leerPortada();
    pintarNovedades();
    if (repintar === "todo") pintar(actual);
    else pintarMigas(actual);
    pintarAvisos();
    pintarAvisoCuenta();
  });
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
    // La misma vista, salvo el índice de otra etiqueta (?etiqueta=…: misma ruta, otra página).
    if (
      claveDe(r) === claveDe(actual) &&
      (r.vista !== "indice" || etiquetaDe(u) === etiquetaPintada) &&
      !(r.vista === "nodo" && revisionDe(u) !== revisionPintada)
    )
      return;
    pintar(r);
    pintarAvisos();
    if (como === "clic") {
      // El foco, al contenido nuevo (quien usa un lector de pantalla oye dónde está), y arriba.
      elVista.focus({ preventScroll: true });
      scrollTo(0, 0);
    }
  },
});

addEventListener("pagehide", (e: PageTransitionEvent) => {
  // Si la página va a la caché de ida y vuelta (persisted), puede volver: no se despide, pero su cursor
  // deja de anunciarse (presencia).
  if (e.persisted) cliente.oculta();
  else cliente.adios();
});
