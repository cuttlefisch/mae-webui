// SPDX-License-Identifier: GPL-3.0-or-later
// Los tipos de lo que el editor usa de router.js (de MAE, vendorizado: PROCEDENCIA.org). Este fichero
// es de mae-web, no de MAE: solo declara themeControls, el componente del modo y las paletas (ADR-0019,
// el primer contrato, 2026-11-23).
export interface ComponenteDelSitio {
  id: string;
  init(o: { root: Document }): (() => void) | undefined;
}
export function themeControls(win: Window): ComponenteDelSitio;
