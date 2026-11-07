// SPDX-License-Identifier: GPL-3.0-or-later
// Documentos org sintéticos y deterministas (semilla fija) para las pruebas: nunca contenido de una
// KB real. Mezclan lo que cambia la composición: encabezados con etiquetas, listas, enlaces id: a
// destinos del mapa y a uno que no está, macros (también de hora), tablas, bloques, notas al pie,
// transclusiones, subárboles :noexport: y COMMENT, bloques comment, texto con caracteres de 2, 3 y 4
// bytes en UTF-8 y algún sustituto suelto. Una de cada tres semillas usa finales de línea CRLF.
import type { EntradaComposicion } from "../../src/mae-org/componer";

/** Generador mulberry32: rápido, determinista y uniforme en [0, 1). */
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

const PALABRAS = ["nodo", "grafo", "ñandú", "camión", "Ωmega", "𝄞clave", "emoji😀", "año", "dato"];

export function documentoSintetico(semilla: number): EntradaComposicion {
  const azar = generador(semilla);
  const elegir = <T>(xs: readonly T[]): T => xs[Math.floor(azar() * xs.length)] as T;
  const frase = (n: number): string => Array.from({ length: n }, () => elegir(PALABRAS)).join(" ");
  const ids = Array.from({ length: 4 }, (_, i) => `n${String(semilla)}-${String(i)}`);
  const enlaces = Object.fromEntries(
    ids.slice(0, 3).map((id) => [id, { href: `/${id}`, title: `Título ${id}` }]),
  );
  const lineas: string[] = [`#+title: ${frase(3)}`, "#+MACRO: saludo Hola, $1", ""];
  const bloques = 4 + Math.floor(azar() * 6);
  for (let i = 0; i < bloques; i++) {
    const nivel = 1 + Math.floor(azar() * 3);
    lineas.push(`${"*".repeat(nivel)} ${frase(2)} :${elegir(["a", "b", "c"])}:`);
    switch (Math.floor(azar() * 9)) {
      case 0:
        lineas.push(`Ver [[id:${elegir(ids)}][${frase(2)}]] y [[id:${elegir(ids)}]].`);
        break;
      case 1:
        lineas.push(`- ${frase(3)}`, `- [ ] ${frase(2)}`, `  - ${frase(1)}`);
        break;
      case 2:
        lineas.push(`{{{saludo(${frase(1)})}}} el {{{time(%Y)}}}.`);
        break;
      case 3:
        lineas.push("| a | b |", "|---+---|", `| ${frase(1)} | ${frase(1)} |`);
        break;
      case 4:
        lineas.push("#+begin_src sh", `echo ${frase(1)}`, "#+end_src");
        break;
      case 5:
        lineas.push(`#+transclude: [[id:${elegir(ids)}]]`);
        break;
      case 6:
        lineas.push(
          `${"*".repeat(nivel + 1)} ${elegir(["COMMENT ", ""])}${frase(1)} :noexport:`,
          frase(2),
        );
        break;
      case 7:
        lineas.push("#+begin_comment", frase(2), "#+end_comment", `suelto \ud800 ${frase(1)}`);
        break;
      default:
        lineas.push(`${frase(4)}[fn:${String(i)}].`, "", `[fn:${String(i)}] ${frase(2)}`);
    }
    lineas.push("");
  }
  return { texto: lineas.join(semilla % 3 === 0 ? "\r\n" : "\n"), enlaces };
}
