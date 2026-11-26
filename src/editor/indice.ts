// SPDX-License-Identifier: GPL-3.0-or-later
// El índice: /src/editor/indice.html?editor=editor-a&kb=demo (por C). Lista los nodos de
// la KB (de la colección viva, por el mismo SharedWorker que el editor) y abre cada uno en el editor.
// Se pone al día solo: un nodo que se añade o se quita aparece o desaparece.
import {
  baseLector,
  enlaceClave,
  enlaceEditor,
  enlaceLector,
  enlaceRevision,
  exigirKbValida,
  leerParametros,
  nombreTrabajador,
} from "./parametros.ts";
import { identidad } from "./identidad.ts";
import { ClientePestana } from "./pestana.ts";
import { ClienteSesion, montarSesion } from "./sesion.ts";

const parametros = leerParametros(location.search);
exigirKbValida(parametros, document.getElementById("estado"));
const { editor, kb, url } = parametros;

const elEstado = document.getElementById("estado") as HTMLElement;
const elLista = document.getElementById("nodos") as HTMLUListElement;
const elAviso = document.getElementById("aviso") as HTMLElement;
(document.getElementById("kb") as HTMLElement).textContent = `${kb} (${editor})`;
// «Ver»: el índice de la KB en el lector, si hay uno configurado.
const aVer = enlaceLector(baseLector(), kb);
if (aVer !== null) {
  const a = document.createElement("a");
  a.id = "a-ver";
  a.href = aVer;
  a.textContent = "Ver";
  (document.getElementById("kb") as HTMLElement).after(a);
}

const trabajador = new SharedWorker(new URL("./trabajador-compartido.ts", import.meta.url), {
  type: "module",
  name: nombreTrabajador(parametros),
});
const cliente = new ClientePestana(trabajador.port, { editor, kb, url });
// Con la sesión del servidor (la configuración, nunca la URL: identidad.ts): entrar, salir y quién
// es, y las KB de quien entró.
if (identidad().tipo === "servidor") {
  // La página de la clave (ADR-0017), con los mismos parámetros: la misma sesión.
  const aClave = document.createElement("a");
  aClave.id = "a-clave";
  aClave.href = enlaceClave(parametros);
  aClave.textContent = "Tu clave de MAE";
  (document.getElementById("kb") as HTMLElement).after(aClave);
  montarSesion(
    document.querySelector("header") as HTMLElement,
    new ClienteSesion(trabajador.port),
    { conKbs: true },
  );
}
// «Revisión»: la revisión de documentos de la KB, junto a su nombre, solo con una KB en la URL.
if (new URLSearchParams(location.search).has("kb")) {
  const aRevision = document.createElement("a");
  aRevision.id = "a-revision";
  aRevision.href = enlaceRevision(parametros);
  aRevision.textContent = "Revisión";
  (document.getElementById("kb") as HTMLElement).after(aRevision);
}
cliente.alCambiarEstado = (e) => {
  elEstado.dataset["estado"] = e.estado;
  elEstado.textContent = e.detalle ? `${e.estado}: ${e.detalle}` : e.estado;
  // La sesión terminó (ya no es miembro, otro con su identidad…): la lista ya no vale.
  if (e.estado === "bloqueado" || e.estado === "cerrado") {
    elLista.replaceChildren();
    elAviso.textContent = "la lista ya no vale: mira el estado";
  }
};
cliente.alIndice = (nodos) => {
  // Por título, y a igual título por identificador: siempre en el mismo orden.
  const orden = [...nodos].sort(
    (a, b) => a.titulo.localeCompare(b.titulo) || a.id.localeCompare(b.id),
  );
  // Solo texto (textContent): un título nunca se lee como marcado.
  elLista.replaceChildren(
    ...orden.map((n) => {
      const li = document.createElement("li");
      li.dataset["nodo"] = n.id;
      const a = document.createElement("a");
      a.href = enlaceEditor(parametros, n.id);
      // Aislado (bdi): un título con texto de derecha a izquierda no descoloca lo de al lado.
      const titulo = document.createElement("bdi");
      titulo.textContent = n.titulo;
      a.append(titulo);
      const id = document.createElement("code");
      id.textContent = n.id;
      li.append(a, " ", id);
      return li;
    }),
  );
  elAviso.textContent = orden.length === 0 ? "esta KB no tiene nodos" : "";
  document.body.dataset["listo"] = "1";
};
cliente.pedirIndice();
addEventListener("pagehide", (e: PageTransitionEvent) => {
  if (!e.persisted) cliente.adios();
});
