// SPDX-License-Identifier: GPL-3.0-or-later
// La columna derecha de la app (vista-derecha.ts) mientras existe, y el único camino para quitarla:
// soltarla sin destroy() deja vivos su grafo y su suscripción al índice.

/** What the app drops the column from: the column, the frame and the button that folds it. */
export interface RightColumnPlace {
  column: Pick<Element, "replaceChildren">;
  frame: Pick<Element, "toggleAttribute">;
  fold: Pick<HTMLElement, "hidden">;
}

export class RightColumnSlot<C extends { destroy(): void }> {
  private held: C | undefined;
  private readonly make: () => C;
  private readonly place: () => RightColumnPlace;

  constructor(make: () => C, place: () => RightColumnPlace) {
    this.make = make;
    this.place = place;
  }

  /** The column, the same one until it is dropped. */
  get(): C {
    return (this.held ??= this.make());
  }

  /** Releases it; what the page shows there is left to the caller. */
  drop(): void {
    this.held?.destroy();
    this.held = undefined;
  }

  /** Releases it and leaves its place empty and out of the frame. */
  hide(): void {
    this.drop();
    const p = this.place();
    p.column.replaceChildren();
    p.frame.toggleAttribute("data-sin-derecha", true);
    p.fold.hidden = true;
  }
}
