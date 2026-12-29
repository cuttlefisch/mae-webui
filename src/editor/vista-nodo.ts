// SPDX-License-Identifier: GPL-3.0-or-later
// La vista de un nodo en el editor (/_/editor/<kb>/nodo/<id>, ADR-0020): lectura primero (la página
// compuesta, como en el sitio: vista-lectura.ts), y al editar, el texto con el resaltado de mae-org y
// la barra de formato; los campos de la cabecera. Se monta en la carcasa
// (app.ts) y se desmonta al ir a otra vista: el SharedWorker, su sesión y el worker de mae-org siguen.
import { montarFilaRevision } from "./vista-fila-revision.ts";
import { montarBorrarPagina } from "./vista-paginas.ts";
import { montarHistorial } from "./vista-historial.ts";
import {
  detalleEnIdioma,
  nombreDeCopia,
  textoDeModo,
  textoDePresentes,
} from "./estado-conexion.ts";
import { cursoresDe } from "./presencia-cm.ts";
import { type EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { esquemaDe, pintarEsquema } from "../componentes/esquema.ts";
import { mapaDeEnlaces } from "../mae-org/enlaces.ts";
import { pedidorDeBorradas } from "../demonio/titulos-kb.ts";
import type { ClienteMaeOrg } from "../mae-org/cliente.ts";
import { montarBarra } from "./barra.ts";
import { montarCabecera } from "./cabecera.ts";
import { montarFichas, montarMarca } from "./fichas.ts";
import { montarPropiedades } from "./propiedades.ts";
import { abrirBuscador, fuenteDeNodos } from "./buscador-nodos.ts";
import { almacenLocal, cambiarModo, guardarModo, leerModo } from "./formato-cm.ts";
import type { NodoDelIndice } from "./mensajes.ts";
import { PaginaFueraDeKb, PaginaNoAbierta, type ClientePestana } from "./pestana.ts";
import { crearVista, extensionesDeVista } from "./vista.ts";
import { ControlVistaPrevia } from "./vista-previa.ts";
import { adjuntosDe } from "../mae-org/adjuntos.ts";
import { FLOOR_MODEL_NODE } from "./rutas.ts";
import { FLOORS_TEXT } from "./textos-plantas.ts";
import { uiLanguage } from "./idioma.ts";
import { PAGE_TEXT } from "./textos-pagina.ts";
import { montarLectura } from "./vista-lectura.ts";
import { montarMetaPagina } from "./meta-pagina.ts";

export interface ContextoNodo {
  cliente: ClientePestana;
  maeOrg: () => ClienteMaeOrg;
  /** Se suscribe al índice de la KB (lo llama ya con el último, si lo hay); devuelve cómo dejarlo. */
  alIndice(f: (nodos: readonly NodoDelIndice[]) => void): () => void;
  /**
   * El turno de un nodo en esta pestaña: se espera a que otra vista del mismo nodo (una que se
   * desmontó mientras se abría) lo haya cerrado. Devuelve cómo soltarlo, ya cerrado.
   */
  turno(id: string): Promise<() => void>;
  /** Cuando la vista está lista (o no se pudo abrir el nodo). */
  lista(estado: "1" | "error"): void;
  /** La KB (para reconocer las direcciones de sus páginas al pegar o soltar) y la dirección de sus
   * revisiones (la fila del estado de la revisión). */
  /** La vista de las plantas de la KB: la página del mapa (floor-model) lleva a ella. */
  plantas?: string;
  kb: string;
  revisiones: string;
  /** La dirección del índice de la KB (para volver desde un nodo parado). */
  indice: string;
  /** Se borró esta página desde aquí: su id y el título que tenía. */
  borrada?: (id: string, titulo: string) => void;
  /**
   * La dirección de una página de la KB (parametros.ts, enlacePagina), sin consulta: la de sus enlaces
   * del cuerpo (la consulta de la vista la pone el clic, vista-previa.ts).
   */
  paginaHref: (id: string) => string;
  /**
   * La huella de quien escribe en esta pestaña: el principal de session/hello que dice el SharedWorker
   * (clave-trabajador.ts, «vinculada»), si ya se sabe. El historial dice «tú» en sus versiones.
   */
  yo?: () => string | undefined;
  /** Avisa cuando cambia la huella propia (vista-historial.ts); devuelve cómo dejar de oír. */
  alCambiarYo?: (f: () => void) => () => void;
  /** Avisa cada vez que lo escrito queda todo guardado (la fila de la revisión); devuelve cómo dejar de oír. */
  alGuardado?: (f: () => void) => () => void;
}

export { CLAVE_VISTA_PREVIA } from "./vista-lectura.ts";

/**
 * Monta el nodo `idNodo`: en `centro`, la plantilla t-nodo (la barra, la hoja y la vista previa); en
 * `derecha`, t-nodo-der (los campos y el esquema). Devuelve cómo desmontarlo.
 */
export function montarNodo(
  raices: { centro: HTMLElement; derecha: HTMLElement },
  ctx: ContextoNodo,
  idNodo: string,
): () => void {
  const buscar = (sel: string): HTMLElement => {
    const e =
      raices.centro.querySelector<HTMLElement>(sel) ??
      raices.derecha.querySelector<HTMLElement>(sel);
    if (e === null) throw new Error(`la vista del nodo no tiene ${sel}`);
    return e;
  };
  const { cliente } = ctx;
  const t = PAGE_TEXT[uiLanguage()];
  const elModo = buscar("#modo");
  // El centro: la lectura primero, «Editar» y «Hecho», el título y la página compuesta.
  const lectura = montarLectura(raices.centro, idNodo, ctx.kb);

  // Lo cambia el desmontar (abajo), mientras se abre el nodo: se lee con sigueViva(), no se da por true.
  let vivo = true;
  const sigueViva = () => vivo;
  const al: (() => void)[] = [];
  al.push(() => {
    lectura.soltar();
  });
  // Los títulos del índice (lo que quien edita ya puede leer): el texto de un enlace pegado o soltado.
  const titulosDelIndice = new Map<string, string>();
  al.push(
    ctx.alIndice((nodos) => {
      titulosDelIndice.clear();
      for (const n of nodos) titulosDelIndice.set(n.id, n.titulo);
    }),
  );
  // El estado de la revisión de la página, en «Estado y prioridad».
  al.push(
    montarFilaRevision(raices.derecha, {
      kb: ctx.kb,
      nodo: idNodo,
      revisiones: ctx.revisiones,
      pageTitle: () => (buscar("#titulo") as HTMLInputElement).value || idNodo,
      ...(ctx.alGuardado === undefined ? {} : { alGuardado: ctx.alGuardado }),
    }),
  );
  // La página del mapa de las plantas (floor-model): su fuente es un bloque JSON; arriba, qué es y el
  // camino a la vista de las plantas (el explorador y el índice ya llevan a ella).
  if (idNodo === FLOOR_MODEL_NODE && ctx.plantas !== undefined) {
    const tm = FLOORS_TEXT[uiLanguage()].mapPage;
    const aviso = document.createElement("p");
    aviso.className = "aviso-mapa";
    aviso.id = "aviso-mapa";
    const a = document.createElement("a");
    a.href = ctx.plantas;
    a.textContent = tm.link;
    aviso.append(`${tm.text} `, a);
    buscar("#meta-pagina").before(aviso);
    al.push(() => {
      aviso.remove();
    });
  }
  // El historial de la página (columna derecha): se lee al abrir su sección.
  al.push(montarHistorial(raices.derecha, cliente, idNodo, ctx.yo, ctx.alCambiarYo));
  // «Borrar esta página» (columna derecha): borrada, al índice.
  al.push(
    montarBorrarPagina(
      raices.derecha,
      () => cliente.borrarPagina(idNodo),
      ctx.indice,
      () => (buscar("#titulo") as HTMLInputElement).value || idNodo,
      () => cliente.leer("kb/query.links", { node_id: idNodo, direction: "to" }),
      (titulo) => ctx.borrada?.(idNodo, titulo),
    ),
  );
  const maeOrg = ctx.maeOrg();

  // La vista previa: la página tal como la compondrá el lector, con el mapa de enlaces de la KB.
  const creada: { vista?: ReturnType<typeof crearVista> } = {};
  const { pintor } = lectura;
  const vistaPrevia = new ControlVistaPrevia({
    componer: (e) => maeOrg.componer(e),
    leerTexto: () => creada.vista?.state.sliceDoc() ?? "",
    pintor,
  });
  al.push(() => {
    vistaPrevia.parar();
  });
  // El esquema (columna derecha): los encabezados del texto, cada uno lleva a su línea. Se vuelve a
  // pintar como mucho una vez por fotograma.
  let esquemaPedido = 0;
  const pintarElEsquema = () => {
    esquemaPedido = 0;
    const v = creada.vista;
    if (v === undefined) return;
    const encabezados = esquemaDe(v.state.sliceDoc());
    pintarEsquema(buscar("#esquema"), buscar("#n-esquema"), encabezados, (linea) => {
      // Leyendo, al apartado en la página compuesta (el mismo orden que los encabezados del texto).
      if (lectura.leyendo()) {
        lectura.pintor.irAlApartado(encabezados.findIndex((e) => e.linea === linea));
        return;
      }
      const l = v.state.doc.line(Math.min(linea, v.state.doc.lines));
      v.dispatch({ selection: { anchor: l.from }, scrollIntoView: true });
      v.focus();
    });
  };
  const cambioElEsquema = () => {
    if (esquemaPedido === 0) esquemaPedido = requestAnimationFrame(pintarElEsquema);
  };
  al.push(() => {
    if (esquemaPedido !== 0) cancelAnimationFrame(esquemaPedido);
  });
  // Los nodos de la KB, para el buscador del enlace.
  const nodosIndice = fuenteDeNodos();
  const elegirNodo = () => abrirBuscador(document.body, nodosIndice);
  // Las páginas en la papelera (ADR-125 D6 de MAE): otra vez con cada índice (borrar o restaurar una
  // lo cambia); vale la respuesta de la última petición (titulos-kb.ts).
  const pedirBorradas = pedidorDeBorradas(
    (m, p) => cliente.leer(m, p),
    (b) => {
      vistaPrevia.cambiaronLasBorradas(b);
    },
    sigueViva,
  );
  al.push(
    ctx.alIndice((nodos) => {
      nodosIndice.poner(nodos);
      vistaPrevia.cambiaronLosEnlaces(mapaDeEnlaces(nodos, ctx.paginaHref));
      void pedirBorradas();
    }),
  );

  // El modo de formato a la vista: el que se eligió la última vez en este navegador.
  const preferencia = { formato: leerModo(almacenLocal()) };
  const botonFormato = buscar("#modo-formato") as HTMLButtonElement;
  const pintarBotonFormato = () => {
    botonFormato.setAttribute("aria-pressed", String(preferencia.formato));
    // El modo, en el editor: la hoja de estilo da la letra y los títulos de cada uno (estilos.css).
    buscar("#editor").dataset["modo"] = preferencia.formato ? "formato" : "org";
  };
  pintarBotonFormato();

  void (async () => {
    const soltar = await ctx.turno(idNodo);
    if (!sigueViva()) {
      soltar();
      return;
    }
    let abierto: Awaited<ReturnType<typeof cliente.abrir>>;
    try {
      abierto = await cliente.abrir(
        idNodo,
        extensionesDeVista(
          {
            resaltar: (t, documento, tocado) => maeOrg.resaltarDocumento(t, documento, tocado),
            olvidar: (documento) => {
              void maeOrg.olvidar(documento);
            },
          },
          () => {
            vistaPrevia.cambioElTexto();
            cambioElEsquema();
          },
          { formatear: (t) => maeOrg.formato(t), inicial: () => preferencia.formato },
          elegirNodo,
          {
            origen: location.origin,
            kb: ctx.kb,
            actual: () => idNodo,
            titulo: (pagina) => titulosDelIndice.get(pagina),
            avisar: (texto) => {
              const el = buscar("#aviso-enlace");
              el.textContent = texto;
            },
          },
        ),
      );
    } catch (e) {
      soltar();
      if (!sigueViva()) return;
      // No se pudo abrir (no está en la KB, no es miembro…): se dice, en vez de una página en blanco.
      // Una que no está en la KB, en palabras de la persona (no el mensaje interno de la sesión).
      elModo.textContent =
        e instanceof PaginaFueraDeKb
          ? t.notInKb
          : t.couldNotOpen(
              idNodo,
              detalleEnIdioma(
                e instanceof Error ? e.message : String(e),
                uiLanguage(),
                e instanceof PaginaNoAbierta ? e.motivoSesion : undefined,
              ),
            );
      ctx.lista("error");
      return;
    }
    // Se fue a otra vista mientras se abría: se cierra sin pintar nada.
    if (!sigueViva()) {
      cliente.cerrar(idNodo);
      soltar();
      return;
    }
    const { nodo, estado } = abierto;
    const vista = crearVista(buscar("#editor"), nodo, estado);
    // Sin conexión y con algo sin mandar, «Guardar una copia» (app.ts la enseña): el texto de ahora,
    // con lo no mandado, en un fichero .org que guarda quien edita. Nada se guarda en el navegador.
    const guardarCopia = buscar("#guardar-copia");
    const alGuardarCopia = () => {
      const titulo = document.getElementById("ruta-actual")?.textContent ?? "";
      descargarTexto(nombreDeCopia(titulo, idNodo), vista.state.doc.toString());
    };
    guardarCopia.addEventListener("click", alGuardarCopia);
    al.push(() => {
      guardarCopia.removeEventListener("click", alGuardarCopia);
    });
    creada.vista = vista;
    lectura.abierta(vista);
    // Quién más está en esta página (sus cursores, con su nombre: presencia-cm.ts), en una línea.
    const elPresentes = buscar("#presentes");
    const pintarPresentes = (s: EditorState) => {
      const texto = textoDePresentes(cursoresDe(s).map((c) => c.nombre));
      if (elPresentes.textContent !== texto) elPresentes.textContent = texto;
    };
    vista.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((u) => {
          pintarPresentes(u.state);
        }),
      ),
    });
    pintarPresentes(vista.state);
    pintarElEsquema();
    al.push(() => {
      vista.destroy();
      cliente.cerrar(idNodo);
      soltar();
    });
    const barra = montarBarra(buscar("#barra-formato"), () => creada.vista, elegirNodo);
    const pintarBarra = () => {
      barra.pintar(preferencia.formato, nodo.modo.soloLectura || nodo.modo.parado !== undefined);
    };
    botonFormato.addEventListener("click", () => {
      preferencia.formato = !preferencia.formato;
      guardarModo(almacenLocal(), preferencia.formato);
      pintarBotonFormato();
      pintarBarra();
      vista.dispatch({ effects: cambiarModo.of(preferencia.formato) });
    });
    botonFormato.disabled = false;
    // La cabecera del nodo: el título.
    const elTitulo = buscar("#titulo") as HTMLInputElement;
    const cabecera = montarCabecera(elTitulo, nodo, () => document.activeElement === elTitulo);
    // El h1 de la lectura sigue al título: lo que llega (alCambiarTitulo) y lo que se escribe.
    const pintarCampoTitulo = nodo.alCambiarTitulo;
    nodo.alCambiarTitulo = () => {
      pintarCampoTitulo();
      lectura.titulo(nodo.titulo);
    };
    elTitulo.addEventListener("input", () => {
      lectura.titulo(nodo.titulo);
    });
    lectura.titulo(nodo.titulo);
    const fichas = [
      // Las etiquetas y los alias.
      ...(["etiquetas", "alias"] as const).map((c) => montarFichas(buscar(`#${c}`), c, nodo)),
      // El TODO y la prioridad.
      ...(["todo", "prioridad"] as const).map((m) => montarMarca(buscar(`#${m}`), m, nodo)),
      // Las propiedades.
      montarPropiedades(buscar("#propiedades"), nodo),
      // Bajo el título: las fechas, las propiedades clave, las etiquetas y «Copiar enlace».
      montarMetaPagina(buscar("#meta-pagina"), nodo, {
        kb: ctx.kb,
        read: (m, p) => cliente.leer(m, p),
      }),
    ];
    // Los adjuntos del nodo (sus imágenes en la página): una lectura al abrir. Si falla, la página
    // sale sin ellos (cada [[attachment:…]], sin resolver), como antes de llegar.
    cliente.leer("kb/query.get", { node_id: idNodo }).then(
      (r) => {
        if (!sigueViva()) return;
        const campos = typeof r === "object" && r !== null ? (r as Record<string, unknown>) : {};
        const a = adjuntosDe(ctx.kb, campos["attachments"]);
        if (a !== null) vistaPrevia.cambiaronLosAdjuntos(a);
      },
      () => undefined,
    );
    // Si MAE negó el título nuevo en la lista de la KB (el índice sigue con el de antes), se dice aquí.
    const avisoLista = buscar("#titulo-lista-aviso");
    nodo.alTituloLista = (error) => {
      avisoLista.textContent = error === null ? "" : t.titleNotAccepted(error);
      avisoLista.hidden = error === null;
    };
    nodo.alCambiarCabecera = () => {
      for (const f of fichas) f.pintar();
    };
    // En palabras; parado, con la vuelta al índice (lo escrito sigue en la página, de solo lectura).
    const pintarModo = () => {
      const m = nodo.modo;
      const texto = textoDeModo(m) ?? "";
      elModo.dataset["modo"] = m.parado ? "parado" : m.soloLectura ? "solo-lectura" : "";
      if (m.parado) {
        const volver = document.createElement("a");
        volver.href = ctx.indice;
        volver.textContent = t.backToIndex;
        elModo.replaceChildren(texto, " ", volver);
      } else {
        elModo.textContent = texto;
      }
    };
    nodo.alCambiarModo = () => {
      pintarModo();
      pintarBarra();
      cabecera.pintar();
      for (const f of fichas) f.pintar();
    };
    nodo.alAviso = (m) => {
      elModo.textContent = m;
    };
    pintarModo();
    pintarBarra();
    // Cuando la pestaña no se ve, su cursor deja de anunciarse (presencia); al volver con el foco, vuelve.
    const alVerse = () => {
      if (document.hidden) cliente.oculta();
      else if (vista.hasFocus) nodo.trasCursor(true);
    };
    document.addEventListener("visibilitychange", alVerse);
    al.push(() => {
      document.removeEventListener("visibilitychange", alVerse);
    });
    // Para las pruebas de navegador.
    Object.assign(globalThis, {
      editor: { vista, cliente, nodo, maeOrg, vistaPrevia: pintor, titulo: elTitulo },
    });
    al.push(() => {
      Reflect.deleteProperty(globalThis, "editor");
    });
    ctx.lista("1");
  })();

  return () => {
    vivo = false;
    for (const f of al.reverse()) f();
  };
}

/**
 * Descarga `texto` como `nombre`: un enlace a un Blob, pulsado y quitado; el Blob, revocado al minuto
 * (revocarlo en seguida cancela la descarga en algunos navegadores; clave-vista.ts igual).
 */
function descargarTexto(nombre: string, texto: string): void {
  const url = URL.createObjectURL(new Blob([texto], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}
