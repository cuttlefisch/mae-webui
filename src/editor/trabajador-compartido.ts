// SPDX-License-Identifier: GPL-3.0-or-later
// El SharedWorker del editor (ADR-0004): uno por navegador, editor y KB (su nombre lo dice). Dueño del
// único socket y del Y.Doc de cada nodo; las pestañas se conectan por su puerto (despacho.ts). El
// socket va al demonio por C, en el mismo origen (conector.ts). Los tokens y tickets de C se quedan
// aquí: nunca van a una pestaña.
//
// La fuente de los tickets la elige la configuración (identidad.ts), nunca la URL: con «servidor», la
// sesión del servidor (sesion-servidor.ts: su cookie; los tickets de /_/ws/ticket y /ws, sin token en
// el navegador); con OIDC, la sesión de este SharedWorker (oidc.ts), a la que se entra desde las
// pestañas (sesion.ts); si no, la de desarrollo (el servidor de Vite), que solo existe al servir.
import { conectorPara } from "./conector.ts";
import { Despachador } from "./despacho.ts";
import { identidad } from "./identidad.ts";
import { SesionOidc } from "./oidc.ts";
import { ProveedorMae } from "./proveedor.ts";
import { ControlSesion } from "./sesion.ts";
import { SesionDelServidor } from "./sesion-servidor.ts";
import {
  type FuenteDeTicket,
  type FuenteDeToken,
  fuenteDeTokenDesarrollo,
  RUTA_WS_SERVIDOR,
  ticketsDelServidor,
} from "./transporte-c.ts";

const config = identidad();
const origen = self.location.origin;
let fuente: ((editor: string, origen: string) => FuenteDeToken) | undefined;
let tickets: (() => FuenteDeTicket) | undefined;
let control: ControlSesion | undefined;
if (config.tipo === "servidor") {
  control = new ControlSesion(new SesionDelServidor(origen), origen);
  tickets = () => ticketsDelServidor(origen);
} else if (config.tipo === "oidc") {
  const sesion = new SesionOidc({
    emisor: config.emisor,
    cliente: config.cliente,
    audienciaDemonio: config.audienciaDemonio,
    vuelta: new URL(config.vuelta, origen).href,
  });
  control = new ControlSesion(sesion, origen);
  fuente = () => sesion;
} else if (import.meta.env.DEV) {
  fuente = fuenteDeTokenDesarrollo;
} else {
  throw new Error("sin OIDC no hay tokens fuera del servidor de desarrollo");
}

const despacho = new Despachador(
  (c) =>
    new ProveedorMae({
      kb: c.kb,
      // Con el servidor, su /ws (exacta: la KB y el editor van en el protocolo, no en la URL).
      conectar:
        tickets === undefined
          ? conectorPara(c, self.location.href, { ...(fuente ? { fuente } : {}) })
          : conectorPara({ ...c, url: RUTA_WS_SERVIDOR }, self.location.href, { tickets }),
    }),
);

(self as unknown as { onconnect: (e: MessageEvent) => void }).onconnect = (e) => {
  const puerto = e.ports[0];
  if (!puerto) return;
  control?.conectar(puerto);
  despacho.conectar(puerto);
};
