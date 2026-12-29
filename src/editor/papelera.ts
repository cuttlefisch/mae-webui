// SPDX-License-Identifier: GPL-3.0-or-later
// La papelera de la KB (ADR-125 de MAE): «Deshacer» tras borrar una página y,
// en el índice, las que están en la papelera con «Restaurar». Restaurar es el alta del mismo id en la
// lista (kb/collection_node_add con su título, firmada como cualquier alta: ClientePestana.
// renombrarEnLista): MAE lo da a quien la borró, dentro de su ventana, y a la propietaria siempre; a
// los demás, in_bin. La lista sale de kb/query.titles (`deleted`): solo id y título; quién y cuándo
// (kb/bin.list) no se piden todavía. Todo con textContent.
import { pedidorDeBorradas } from "../demonio/titulos-kb.ts";
import type { ControlsText } from "./textos-controles.ts";

/** Lo que se ofrece «Deshacer» tras borrar: 10 minutos. Decide MAE, no este reloj. */
export const PLAZO_DESHACER_MS = 10 * 60 * 1000;

export interface Borrada {
  id: string;
  /** El que tenía; vacío en una KB cifrada. */
  titulo: string;
}

/** Las de kb/query.titles (id → título), por título y, a igual título, por id. */
export function listaDePapelera(borradas: Readonly<Record<string, string>>): Borrada[] {
  return Object.entries(borradas)
    .map(([id, titulo]) => ({ id, titulo }))
    .sort((a, b) => a.titulo.localeCompare(b.titulo) || a.id.localeCompare(b.id));
}

export type EstadoDeshacer =
  null | (Borrada & { fase: "borrada" | "restaurando" | "restaurada"; error?: unknown });

/**
 * El aviso de «Deshacer», sin DOM: lo último borrado, durante `plazo`. Otro borrado lo sustituye (el
 * anterior sigue en la papelera). Con la petición en vuelo no vence; si falla, se queda con su error
 * hasta que se cierre o se vuelva a probar.
 */
export function crearDeshacer(deps: {
  restaurar: (id: string, titulo: string) => Promise<void>;
  pintar: (estado: EstadoDeshacer) => void;
  plazo?: number;
}): {
  borrada: (id: string, titulo: string) => void;
  deshacer: () => void;
  cerrar: () => void;
} {
  let estado: EstadoDeshacer = null;
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const poner = (e: EstadoDeshacer) => {
    estado = e;
    deps.pintar(e);
  };
  const vencer = () => {
    clearTimeout(reloj);
    reloj = setTimeout(() => {
      if (estado?.fase !== "restaurando") poner(null);
    }, deps.plazo ?? PLAZO_DESHACER_MS);
  };
  return {
    borrada(id, titulo) {
      poner({ id, titulo, fase: "borrada" });
      vencer();
    },
    deshacer() {
      if (estado?.fase !== "borrada") return;
      const { id, titulo } = estado;
      const mia: EstadoDeshacer = { id, titulo, fase: "restaurando" };
      poner(mia);
      deps.restaurar(id, titulo).then(
        () => {
          // Otro borrado (o cerrar) entretanto: su aviso no se toca.
          if (estado !== mia) return;
          poner({ id, titulo, fase: "restaurada" });
          vencer();
        },
        (error: unknown) => {
          if (estado !== mia) return;
          clearTimeout(reloj);
          poner({ id, titulo, fase: "borrada", error });
        },
      );
    },
    cerrar() {
      clearTimeout(reloj);
      poner(null);
    },
  };
}

function boton(texto: string, alPulsar: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = texto;
  b.addEventListener("click", alPulsar);
  return b;
}

/** El aviso, en la carcasa (fuera de las vistas: borrar lleva al índice). Devuelve qué llamar al borrar. */
export function montarDeshacer(
  raiz: HTMLElement,
  deps: {
    restaurar: (id: string, titulo: string) => Promise<void>;
    hrefOf: (id: string) => string;
    negativa: (e: unknown) => string;
    text: ControlsText["bin"];
    cerrar: string;
  },
): (id: string, titulo: string) => void {
  const t = deps.text;
  const caja = document.createElement("div");
  caja.id = "deshacer-borrado";
  caja.className = "deshacer-borrado";
  caja.setAttribute("role", "status");
  caja.hidden = true;
  raiz.append(caja);
  const estado = crearDeshacer({
    restaurar: deps.restaurar,
    pintar: (e) => {
      caja.hidden = e === null;
      caja.replaceChildren();
      if (e === null) return;
      const p = document.createElement("p");
      p.textContent =
        e.error !== undefined
          ? deps.negativa(e.error)
          : e.fase === "restaurada"
            ? t.restored(e.titulo)
            : e.fase === "restaurando"
              ? t.restoring
              : t.deleted(e.titulo);
      caja.append(p);
      if (e.fase === "borrada") {
        caja.append(
          boton(t.undo, () => {
            estado.deshacer();
          }),
        );
      }
      if (e.fase === "restaurada") {
        const a = document.createElement("a");
        a.href = deps.hrefOf(e.id);
        a.textContent = t.open;
        caja.append(a);
      }
      caja.append(
        boton(deps.cerrar, () => {
          estado.cerrar();
        }),
      );
    },
  });
  return (id, titulo) => {
    estado.borrada(id, titulo);
  };
}

/**
 * La papelera, al final del índice: plegada, y oculta si no hay ninguna (o no se sabe: un demonio
 * anterior, o quien solo lee la vista publicada). Se pide otra vez con cada índice. Devuelve cómo
 * desmontarla.
 */
export function montarPapelera(
  raiz: ParentNode,
  deps: {
    onIndex: (f: () => void) => () => void;
    leer: (metodo: string, params: Record<string, unknown>) => Promise<unknown>;
    restaurar: (id: string, titulo: string) => Promise<void>;
    /** Si se ofrece a quien mira (quien no puede escribir aquí, no). */
    puede: () => boolean;
    negativa: (e: unknown) => string;
    text: ControlsText["bin"];
  },
): () => void {
  const t = deps.text;
  const seccion = document.createElement("details");
  seccion.id = "papelera";
  seccion.className = "indice-grupo";
  seccion.hidden = true;
  const titulo = document.createElement("summary");
  const lista = document.createElement("ul");
  lista.className = "indice-lista";
  const aviso = document.createElement("p");
  aviso.setAttribute("role", "status");
  seccion.append(titulo, lista, aviso);
  raiz.append(seccion);
  let viva = true;
  let borradas: Record<string, string> = {};
  const pintar = () => {
    const filas = listaDePapelera(borradas);
    seccion.hidden = !deps.puede() || (filas.length === 0 && aviso.textContent === "");
    titulo.textContent = t.title(filas.length);
    lista.replaceChildren(
      ...filas.map((f) => {
        const li = document.createElement("li");
        li.dataset["nodo"] = f.id;
        const nombre = document.createElement("bdi");
        nombre.textContent = f.titulo === "" ? f.id : f.titulo;
        li.append(nombre, " ");
        // Sin título (KB cifrada) no hay con qué darla de alta otra vez.
        if (f.titulo === "") return li;
        const b = boton(t.restore, () => {
          b.disabled = true;
          aviso.textContent = t.restoring;
          deps.restaurar(f.id, f.titulo).then(
            () => {
              if (!viva) return;
              aviso.textContent = t.restored(f.titulo);
              borradas = Object.fromEntries(Object.entries(borradas).filter(([id]) => id !== f.id));
              pintar();
              void pedir();
            },
            (e: unknown) => {
              if (!viva) return;
              b.disabled = false;
              aviso.textContent = deps.negativa(e);
            },
          );
        });
        b.setAttribute("aria-label", t.restoreLabel(f.titulo));
        li.append(b);
        return li;
      }),
    );
  };
  const pedir = pedidorDeBorradas(
    deps.leer,
    (b) => {
      borradas = b;
      pintar();
    },
    () => viva,
  );
  const dejar = deps.onIndex(() => {
    void pedir();
  });
  return () => {
    viva = false;
    dejar();
    seccion.remove();
  };
}
