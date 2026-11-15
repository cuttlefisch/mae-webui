// SPDX-License-Identifier: GPL-3.0-or-later
// La vuelta de la entrada OIDC (vuelta.html), y de la salida (?salida=1: el proveedor cerró su sesión
// y vuelve aquí; solo se cierra la ventana): lo primero, quitar el código de la URL (y así del
// historial); después, el código, el state o el error, a la página que abrió la ventana (solo a una
// del mismo origen), y cerrarse. Si la ventana perdió a quien la abrió (una Cross-Origin-Opener-Policy
// del proveedor), por un BroadcastChannel del mismo origen. Aquí no se cambia nada por tokens: eso lo
// hace el SharedWorker, que comprueba el state.
import { CANAL_VUELTA, TIPO_VUELTA } from "./sesion.ts";

const q = new URLSearchParams(location.search);
history.replaceState(null, "", location.pathname);

const datos: Record<string, string> = { t: TIPO_VUELTA };
for (const k of ["code", "state", "error", "salida"]) {
  const v = q.get(k);
  if (v !== null && v.length <= 4096) datos[k] = v;
}

const quien = window.opener as Window | null;
if (quien !== null && !quien.closed) {
  quien.postMessage(datos, location.origin);
} else {
  const canal = new BroadcastChannel(CANAL_VUELTA);
  canal.postMessage(datos);
  canal.close();
}
(document.getElementById("vuelta") as HTMLElement).textContent =
  "Puedes cerrar esta ventana y volver a mae-web.";
window.close();
