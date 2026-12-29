// SPDX-License-Identifier: GPL-3.0-or-later
// Las etiquetas y los alias en la cabecera del nodo (ADR-0016): una ficha por valor, que
// se quita con su botón, y un campo para añadir (Intro). Lo que un fichero org no puede llevar se dice
// en el campo y no sale (lo valida también el SharedWorker). De solo lectura o parado, nada se puede
// cambiar.
import {
  CampoInvalido,
  type Conjunto,
  type Marca,
  VALORES_MARCA,
  validarConjunto,
} from "./campos.ts";
import type { NodoEnPestana } from "./pestana.ts";
import { UNSENT_TEXT_ATTR } from "./texto-sin-mandar.ts";

const NOMBRES: Record<Conjunto, { titulo: string; uno: string }> = {
  etiquetas: { titulo: "Etiquetas", uno: "la etiqueta" },
  alias: { titulo: "Alias", uno: "el alias" },
};

export interface Fichas {
  pintar(): void;
}

export function montarFichas(raiz: HTMLElement, campo: Conjunto, nodo: NodoEnPestana): Fichas {
  const doc = raiz.ownerDocument;
  const { titulo, uno } = NOMBRES[campo];
  raiz.classList.add("conjunto");
  raiz.dataset["campo"] = campo;
  const nombre = doc.createElement("span");
  nombre.className = "conjunto-nombre";
  nombre.id = `${raiz.id}-nombre`;
  nombre.textContent = titulo;
  const lista = doc.createElement("ul");
  lista.setAttribute("aria-labelledby", nombre.id);
  const nuevo = doc.createElement("input");
  nuevo.type = "text";
  nuevo.autocomplete = "off";
  nuevo.placeholder = "añadir…";
  nuevo.setAttribute(UNSENT_TEXT_ATTR, "");
  nuevo.setAttribute("aria-label", `Añadir ${uno}`);
  const aviso = doc.createElement("span");
  aviso.className = "conjunto-aviso";
  aviso.id = `${raiz.id}-aviso`;
  aviso.setAttribute("aria-live", "polite");
  nuevo.setAttribute("aria-describedby", aviso.id);
  raiz.replaceChildren(nombre, lista, nuevo, aviso);

  const bloqueado = () => nodo.modo.soloLectura || nodo.modo.parado !== undefined;
  const pintar = () => {
    const cerrado = bloqueado();
    nuevo.disabled = cerrado;
    // El foco en el botón de una ficha no se pierde al pintar otra vez (lo que cambió otro).
    const activo = doc.activeElement;
    const enfocada =
      activo instanceof HTMLButtonElement && lista.contains(activo)
        ? activo.dataset["valor"]
        : undefined;
    lista.replaceChildren(
      ...nodo.conjunto(campo).map((valor) => {
        const li = doc.createElement("li");
        li.className = "ficha";
        const texto = doc.createElement("span");
        texto.textContent = valor;
        const quitar = doc.createElement("button");
        quitar.type = "button";
        quitar.textContent = "×";
        quitar.setAttribute("aria-label", `Quitar ${uno} ${valor}`);
        quitar.disabled = cerrado;
        quitar.dataset["valor"] = valor;
        quitar.addEventListener("click", () => {
          // El botón ya no estará: pintar deja el foco en el campo de añadir.
          nodo.cambiarConjunto(campo, "quitar", valor);
        });
        li.replaceChildren(texto, quitar);
        return li;
      }),
    );
    if (enfocada !== undefined) {
      const mismo = [...lista.querySelectorAll("button")].find(
        (b) => b.dataset["valor"] === enfocada,
      );
      (mismo ?? nuevo).focus();
    }
  };
  const decir = (mensaje: string) => {
    aviso.textContent = mensaje;
    nuevo.setAttribute("aria-invalid", String(mensaje !== ""));
  };
  nuevo.addEventListener("keydown", (e) => {
    // Safari da el Intro que cierra una composición con isComposing falso y keyCode 229.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    const valor = nuevo.value.trim();
    if (valor === "") return;
    try {
      validarConjunto(campo, valor);
    } catch (error) {
      if (!(error instanceof CampoInvalido)) throw error;
      decir(error.message);
      return;
    }
    decir("");
    nuevo.value = "";
    nodo.cambiarConjunto(campo, "poner", valor);
  });
  nuevo.addEventListener("input", () => {
    if (aviso.textContent) decir("");
  });
  pintar();
  return { pintar };
}

const MARCAS_UI: Record<Marca, { titulo: string; sin: string }> = {
  todo: { titulo: "Estado", sin: "sin estado" },
  prioridad: { titulo: "Prioridad", sin: "sin prioridad" },
};

/**
 * El TODO o la prioridad: un desplegable con sus valores (los de org por defecto) y
 * «sin …», que la quita. En una KB org-literal-v1 no se enseña (no saldría al exportar); de solo
 * lectura o parado, no se puede cambiar.
 */
export function montarMarca(raiz: HTMLElement, campo: Marca, nodo: NodoEnPestana): Fichas {
  const doc = raiz.ownerDocument;
  const { titulo, sin } = MARCAS_UI[campo];
  raiz.classList.add("marca");
  const etiqueta = doc.createElement("label");
  etiqueta.textContent = titulo;
  const lista = doc.createElement("select");
  lista.id = `${raiz.id}-valor`;
  etiqueta.htmlFor = lista.id;
  const ninguna = doc.createElement("option");
  ninguna.value = "";
  ninguna.textContent = sin;
  lista.append(
    ninguna,
    ...VALORES_MARCA[campo].map((v) => {
      const o = doc.createElement("option");
      o.value = v;
      o.textContent = v;
      return o;
    }),
  );
  // Un valor que no es de la lista (de MAE: un fichero con su propia secuencia de TODO). Se enseña
  // tal cual, para no hacerlo pasar por «sin …»; elegir otro lo cambia.
  const ajena = doc.createElement("option");
  raiz.replaceChildren(etiqueta, lista);
  lista.addEventListener("change", () => {
    nodo.ponerMarca(campo, lista.value === "" ? null : lista.value);
  });
  const pintar = () => {
    raiz.hidden = nodo.campos.orgLiteral;
    lista.disabled = nodo.modo.soloLectura || nodo.modo.parado !== undefined;
    const v = nodo.marca(campo);
    if (v !== null && !VALORES_MARCA[campo].includes(v)) {
      ajena.value = v;
      ajena.textContent = v;
      lista.append(ajena);
    } else ajena.remove();
    lista.value = v ?? "";
  };
  pintar();
  return { pintar };
}
