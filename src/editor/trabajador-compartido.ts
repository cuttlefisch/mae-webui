// SPDX-License-Identifier: GPL-3.0-or-later
// El SharedWorker del editor (ADR-0004): uno por navegador, editor y KB (su nombre lo dice). Dueño
// del único socket y del Y.Doc de cada nodo; las pestañas se conectan por su puerto (despacho.ts).
// Por ahora, el socket va al puente de desarrollo.
import { conexionWebSocket } from "./conexion.ts";
import { Despachador } from "./despacho.ts";
import { ProveedorMae } from "./proveedor.ts";

const despacho = new Despachador(
  (c) =>
    new ProveedorMae({
      kb: c.kb,
      conectar: () => conexionWebSocket(() => new WebSocket(c.url)),
    }),
);

(self as unknown as { onconnect: (e: MessageEvent) => void }).onconnect = (e) => {
  const puerto = e.ports[0];
  if (puerto) despacho.conectar(puerto);
};
