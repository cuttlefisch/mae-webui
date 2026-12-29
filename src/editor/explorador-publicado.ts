// SPDX-License-Identifier: GPL-3.0-or-later
// El explorador de quien solo lee la versión publicada (ADR-0008): lo llena la lista publicada, no la
// sesión (que a quien solo lee no le da el borrador). Puro: lo prueba
// pruebas/unidad/explorador-publicado.test.ts; app.ts le pone la lista, el «sigue siendo así» y el
// pintar.
//
// Lo que se recuerda es solo «el explorador tiene ya la lista de esta KB», puesto al llenarlo y quitado
// cada vez que otro lo vacía o lo llena (olvidar): así nunca se queda sin llenar por una petición que
// llegó tarde, falló o se dejó de querer. La lista en sí la lee una vez por pestaña quien la da.

import { CHILD_ORDER_KEY } from "./carpetas.ts";
import type { PageRef } from "./explorador.ts";
import type { FilaPublicada } from "./publicada.ts";

/**
 * Una fila de la lista publicada (o de la de trabajo de una KB de solo lectura, que trae lo mismo),
 * como la pinta el explorador: :KIND: y :CHILD_ORDER: de su cajón.
 */
export function paginaPublicada(
  n: Pick<FilaPublicada, "node_id" | "title" | "tags" | "properties">,
): PageRef {
  const tipo = n.properties["KIND"];
  const orden = n.properties[CHILD_ORDER_KEY];
  return {
    id: n.node_id,
    titulo: n.title,
    etiquetas: n.tags,
    ...(tipo === undefined ? {} : { tipo }),
    ...(orden === undefined ? {} : { ordenHijas: orden }),
  };
}

export interface PublishedFillDeps<L> {
  /** La lista publicada de `kb` (la misma promesa para la misma KB en la pestaña). */
  list(kb: string): Promise<L>;
  /** Si al llegar todavía toca: la vista publicada de esa misma KB. */
  wanted(kb: string): boolean;
  /** Llena el explorador con ella. */
  fill(kb: string, list: L): void;
}

export interface PublishedFill {
  /** Que el explorador tenga la lista de `kb` (si ya la tiene, nada). */
  request(kb: string): void;
  /** El explorador ya no la tiene (lo vació la sesión, o lo llenó con otra cosa). */
  forget(): void;
}

export function publishedFill<L>(d: PublishedFillDeps<L>): PublishedFill {
  let holds: string | undefined;
  return {
    request(kb) {
      if (holds === kb) return;
      d.list(kb).then(
        (l) => {
          if (!d.wanted(kb)) return;
          d.fill(kb, l);
          holds = kb;
        },
        // Una que falla se vuelve a pedir en la próxima vista (quien da la lista la olvida).
        () => undefined,
      );
    },
    forget() {
      holds = undefined;
    },
  };
}
