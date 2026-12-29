// SPDX-License-Identifier: GPL-3.0-or-later
// Ir a una ruta propia sin recargar: por el enrutador de la carcasa, como un clic en uno de sus enlaces.
// Aparte (y sin dependencias) para que la vista previa (vista-previa.ts) lo use sin traer la sesión.

/** Va a `url` por el enrutador de la carcasa (un clic en un enlace propio: sin recargar). */
export function irA(url: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
}
