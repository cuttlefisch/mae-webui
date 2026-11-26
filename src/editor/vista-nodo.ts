// SPDX-License-Identifier: GPL-3.0-or-later
// La vista de un nodo en el editor (/_/editor/<kb>/nodo/<id>, ADR-0020): el texto con el resaltado de
// mae-org, los campos de la cabecera, la barra de formato y la vista previa. Se monta en la carcasa
// (app.ts) y se desmonta al ir a otra vista: el SharedWorker, su sesión y el worker de mae-org siguen.
import { mapaDeEnlaces } from "../mae-org/enlaces.ts";
import type { ClienteMaeOrg } from "../mae-org/cliente.ts";
import { montarBarra } from "./barra.ts";
import { montarCabecera } from "./cabecera.ts";
import { montarFichas, montarMarca } from "./fichas.ts";
import { montarPropiedades } from "./propiedades.ts";
import { abrirBuscador, fuenteDeNodos } from "./buscador-nodos.ts";
import { almacenLocal, cambiarModo, guardarModo, leerModo } from "./formato-cm.ts";
import type { NodoDelIndice } from "./mensajes.ts";
import type { ClientePestana } from "./pestana.ts";
import { crearVista, extensionesDeVista } from "./vista.ts";
import { ControlVistaPrevia, pintorDeMarco } from "./vista-previa.ts";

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
}

/** Monta el nodo `idNodo` en `raiz` (el contenido de la plantilla t-nodo); devuelve cómo desmontarlo. */
export function montarNodo(raiz: HTMLElement, ctx: ContextoNodo, idNodo: string): () => void {
  const buscar = (sel: string): HTMLElement => {
    const e = raiz.querySelector<HTMLElement>(sel);
    if (e === null) throw new Error(`la vista del nodo no tiene ${sel}`);
    return e;
  };
  const { cliente } = ctx;
  const elModo = buscar("#modo");
  buscar("#nodo").textContent = idNodo;
  buscar("#titulo-vista").textContent = idNodo;

  // Lo cambia el desmontar (abajo), mientras se abre el nodo: se lee con sigueViva(), no se da por true.
  let vivo = true;
  const sigueViva = () => vivo;
  const al: (() => void)[] = [];
  const maeOrg = ctx.maeOrg();

  // La vista previa: la página tal como la compondrá el lector, con el mapa de enlaces de la KB.
  const creada: { vista?: ReturnType<typeof crearVista> } = {};
  const pintor = pintorDeMarco(buscar("#vista-previa"), buscar("#vista-previa-estado"));
  const vistaPrevia = new ControlVistaPrevia({
    componer: (e) => maeOrg.componer(e),
    leerTexto: () => creada.vista?.state.sliceDoc() ?? "",
    pintor,
  });
  al.push(() => {
    vistaPrevia.parar();
  });
  // Los nodos de la KB, para el buscador del enlace.
  const nodosIndice = fuenteDeNodos();
  const elegirNodo = () => abrirBuscador(document.body, nodosIndice);
  al.push(
    ctx.alIndice((nodos) => {
      nodosIndice.poner(nodos);
      vistaPrevia.cambiaronLosEnlaces(mapaDeEnlaces(nodos));
    }),
  );

  // El modo de formato a la vista: el que se eligió la última vez en este navegador.
  const preferencia = { formato: leerModo(almacenLocal()) };
  const botonFormato = buscar("#modo-formato") as HTMLButtonElement;
  const pintarBotonFormato = () => {
    botonFormato.setAttribute("aria-pressed", String(preferencia.formato));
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
          },
          { formatear: (t) => maeOrg.formato(t), inicial: () => preferencia.formato },
          elegirNodo,
        ),
      );
    } catch (e) {
      soltar();
      if (!sigueViva()) return;
      // No se pudo abrir (no está en la KB, no es miembro…): se dice, en vez de una página en blanco.
      elModo.textContent = `no se pudo abrir ${idNodo}: ${e instanceof Error ? e.message : String(e)}`;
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
    creada.vista = vista;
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
    const fichas = [
      // Las etiquetas y los alias.
      ...(["etiquetas", "alias"] as const).map((c) => montarFichas(buscar(`#${c}`), c, nodo)),
      // El TODO y la prioridad.
      ...(["todo", "prioridad"] as const).map((m) => montarMarca(buscar(`#${m}`), m, nodo)),
      // Las propiedades.
      montarPropiedades(buscar("#propiedades"), nodo),
    ];
    nodo.alCambiarCabecera = () => {
      for (const f of fichas) f.pintar();
    };
    const pintarModo = () => {
      const m = nodo.modo;
      elModo.textContent = m.parado
        ? `parado (${m.parado.motivo}): ${m.parado.mensaje}`
        : m.soloLectura
          ? "solo lectura"
          : "";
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
