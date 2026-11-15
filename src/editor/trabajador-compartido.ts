// SPDX-License-Identifier: GPL-3.0-or-later
// El SharedWorker del editor (ADR-0004): uno por navegador, editor, KB y transporte (su nombre lo
// dice). Dueño del único socket y del Y.Doc de cada nodo; las pestañas se conectan por su puerto
// (despacho.ts). El socket va al demonio por C, en el mismo origen (conector.ts); o, si la página lo
// pide, al puente de desarrollo. Los tokens y tickets de C se quedan aquí: nunca van a una pestaña.
import { conectorPara } from "./conector.ts";
import { Despachador } from "./despacho.ts";
import { ProveedorMae } from "./proveedor.ts";

const despacho = new Despachador(
  (c) =>
    new ProveedorMae({
      kb: c.kb,
      conectar: conectorPara(c, self.location.href),
    }),
);

(self as unknown as { onconnect: (e: MessageEvent) => void }).onconnect = (e) => {
  const puerto = e.ports[0];
  if (puerto) despacho.conectar(puerto);
};
