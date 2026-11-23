// SPDX-License-Identifier: GPL-3.0-or-later
// Los nombres accesibles de los controles de cada sitio. La batería encuentra cada control por su
// papel y su nombre, nunca por una clase: así juzga igual a la referencia y al candidato, y un control
// sin papel ni nombre no se encuentra (también es un fallo de accesibilidad). Los nombres salen del
// idioma configurado (lista de paridad, §1), así que cada sitio da los suyos: PARIDAD_NOMBRES, un JSON
// con las mismas claves. Por omisión, los de la referencia de hoy con su fijación (en inglés).
import { readFileSync } from "node:fs";

export interface Nombres {
  /** El control de modo claro y oscuro (P-91). */
  modo: string;
  /** El explorador: la región, o el control que la muestra y oculta (P-39 a P-47, P-85). */
  explorador: string;
  /** La región de los enlaces entrantes (P-36 a P-38). */
  entrantes: string;
  /** La región del grafo del panel (P-53, P-89). */
  grafo: string;
  /** Las asas de los paneles: su nombre (P-86, P-87). */
  asaIzquierda: string;
  asaDerecha: string;
  /** Los controles que ocultan cada panel, con el panel a la vista (P-85, P-89, P-90). */
  ocultarIzquierdo: string;
  ocultarDerecho: string;
  /** El control que abre la búsqueda, y la lista de sus resultados (P-30 a P-34). */
  buscar: string;
  resultados: string;
  /** Los controles del grafo: ampliarlo y el interruptor de «estás aquí» (P-53, P-61, P-65). */
  ampliarGrafo: string;
  cerrarGrafo: string;
  aqui: string;
  /** Copiar el enlace de la página y de una sección; el enlace a «novedades» (P-162, P-163). */
  copiarPagina: string;
  copiarSeccion: string;
  novedades: string;
  /** El menú de paletas (P-93 a P-99). */
  paletas: string;
  /** El control que copia un bloque de código (P-109). */
  copiarCodigo: string;
  /** El control de todos los apartados, por lo que hará: desplegar o plegar (P-129). */
  expandirTodo: string;
  contraerTodo: string;
  /** El control que abre una tabla a pantalla completa (P-134). */
  tablaCompleta: string;
  /** Los controles del diálogo de un diagrama: ajustar, tamaño natural, cerrar (P-122 a P-124). */
  ajustar: string;
  natural: string;
  cerrar: string;
}

const REFERENCIA: Nombres = {
  modo: "Dark mode",
  explorador: "Explorer",
  entrantes: "Backlinks",
  grafo: "Graph",
  // Los de quartz-org, en español aunque la locale sea en-US (P-164).
  asaIzquierda: "Ancho del explorador",
  asaDerecha: "Ancho del panel derecho",
  ocultarIzquierdo: "Ocultar el panel izquierdo (explorador y búsqueda)",
  ocultarDerecho: "Ocultar el panel derecho (grafo y retroenlaces)",
  buscar: "Search",
  resultados: "Search results",
  ampliarGrafo: "Expand graph",
  cerrarGrafo: "Close graph",
  aqui: "You are here",
  copiarPagina: "Copiar enlace de esta página",
  copiarSeccion: "Copiar enlace de esta sección",
  novedades: "Novedades",
  paletas: "Paleta de colores",
  copiarCodigo: "Copy source",
  expandirTodo: "Expandir todo",
  contraerTodo: "Contraer todo",
  tablaCompleta: "Pantalla completa",
  ajustar: "Ajustar",
  natural: "100 %",
  cerrar: "Cerrar",
};

export function nombres(): Nombres {
  const f = process.env["PARIDAD_NOMBRES"];
  if (!f) return REFERENCIA;
  return { ...REFERENCIA, ...(JSON.parse(readFileSync(f, "utf8")) as Partial<Nombres>) };
}
