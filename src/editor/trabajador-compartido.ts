// SPDX-License-Identifier: GPL-3.0-or-later
// El SharedWorker del editor (ADR-0004): uno por navegador, editor y KB (su nombre lo dice). Dueño del
// único socket y del Y.Doc de cada nodo; las pestañas se conectan por su puerto (despacho.ts). El
// socket va al demonio por C, en el mismo origen (conector.ts). Los tokens y tickets de C se quedan
// aquí: nunca van a una pestaña.
//
// La fuente de los tickets la elige la configuración (identidad.ts), nunca la URL: con «servidor», la
// sesión del servidor (sesion-servidor.ts: su cookie; los tickets de /_/ws/ticket y /ws, sin token en
// el navegador); si no, la de desarrollo (el servidor de Vite), que solo existe al servir.
import { copiasDelNavegador } from "./copias-dispositivo.ts";
import wasmUrl from "../../vendor/mae-crypto/mae_crypto_wasm.wasm?url";
import { cargarMaeCrypto } from "../mae-crypto/cargar.ts";
import { ControlClave } from "./clave-trabajador.ts";
import { conectorPara } from "./conector.ts";
import { Despachador } from "./despacho.ts";
import { identidad } from "./identidad.ts";
import { Llavero } from "./llavero.ts";
import { ProveedorMae } from "./proveedor.ts";
import { ControlSesion } from "./sesion.ts";
import { SesionDelServidor } from "./sesion-servidor.ts";
import {
  type FuenteDeTicket,
  type FuenteDeToken,
  fuenteDeTokenDesarrollo,
  avisandoAlAcabar,
  RUTA_WS_SERVIDOR,
  ticketsDelServidor,
} from "./transporte-c.ts";

const config = identidad();
const origen = self.location.origin;
let fuente: ((editor: string, origen: string) => FuenteDeToken) | undefined;
let tickets: (() => FuenteDeTicket) | undefined;
let control: ControlSesion | undefined;
let sesion: SesionDelServidor | undefined;
let llavero: Llavero | undefined;
if (config.tipo === "servidor") {
  sesion = new SesionDelServidor(origen);
  control = new ControlSesion(sesion, origen);
  // Un ticket que dice que la sesión ya no está (401, o una negativa terminal) olvida la clave.
  tickets = () =>
    avisandoAlAcabar(ticketsDelServidor(origen), () => {
      llavero?.olvidar("sesion");
    });
  // La clave para editar (llavero.ts): una instancia de mae-crypto nueva por cada vez que se abre, de
  // los bytes del WASM (públicos: se traen una vez), con su huella comprobada (cargar.ts).
  let bytes: Promise<ArrayBuffer> | undefined;
  llavero = new Llavero({
    cargar: async () => {
      bytes ??= fetch(wasmUrl).then(async (r) => {
        if (!r.ok) throw new Error(`no se pudo traer mae-crypto (${String(r.status)})`);
        return r.arrayBuffer();
      });
      return cargarMaeCrypto(await bytes);
    },
  });
} else if (import.meta.env.DEV) {
  fuente = fuenteDeTokenDesarrollo;
} else {
  throw new Error("sin la sesión del servidor no hay tokens fuera del servidor de desarrollo");
}

const despacho = new Despachador(
  (c) =>
    new ProveedorMae({
      kb: c.kb,
      ...(llavero === undefined
        ? {}
        : {
            firma: {
              debe: () => sesion?.debeFirmar(c.kb) ?? true,
              firmar: (o) => llavero.firmar(o),
              firmarManifiesto: (o) => llavero.firmarManifiesto(o),
              signRollback: (o) => llavero.signRollback(o),
              alCerrar: (codigo) => {
                llavero.olvidar(codigo === 4403 ? "principal" : "sesion");
              },
              alPrincipal: (h) => {
                llavero.principal(h);
              },
              alTerminar: () => {
                llavero.olvidar("sesion");
              },
            },
          }),
      // Con el servidor, su /ws (exacta: la KB y el editor van en el protocolo, no en la URL).
      conectar:
        tickets === undefined
          ? conectorPara(c, self.location.href, { ...(fuente ? { fuente } : {}) })
          : conectorPara({ ...c, url: RUTA_WS_SERVIDOR }, self.location.href, { tickets }),
    }),
);

// Con cambios sin mandar, la pestaña entra en una ventana aparte: si se fuera ella, y era la última,
// el SharedWorker se cerraría con ellos (sesion.ts, ClienteSesion.entrar).
if (control !== undefined) control.hayPendiente = () => despacho.hayPendiente;

// La clave: cada edición cuenta para su inactividad; al abrirla, sale lo que esperaba; se olvida
// cuando la sesión del servidor acaba (no con un fallo de red: «error»), y lo que diga /_/yo de si se
// firma en la KB llega a las pestañas y deja salir lo que esperaba a saberlo.
let controlClave: ControlClave | undefined;
if (llavero !== undefined && sesion !== undefined) {
  const ll = llavero;
  const s = sesion;
  despacho.alEditar = () => {
    ll.actividad();
  };
  ll.alCambiar((e) => {
    if (e.abierta) despacho.mandarPendientes();
  });
  const almacenCopias = copiasDelNavegador();
  controlClave = new ControlClave(
    ll,
    () => despacho.principal,
    () => {
      const kb = despacho.kb;
      return kb === undefined ? undefined : s.firmaEn(kb);
    },
    // La copia recordada en este dispositivo (ADR-0017, enmienda del 2026-11-28), por cuenta; sin
    // almacén en este navegador, sin ella.
    almacenCopias === undefined ? undefined : { almacen: almacenCopias, cuenta: () => s.cuenta },
  );
  const cc = controlClave;
  s.alCambiar((e) => {
    if (e.estado === "fuera" || e.estado === "terminada" || e.estado === "sin-segundo-factor")
      ll.olvidar("sesion");
    if (e.estado === "dentro") despacho.mandarPendientes();
    cc.avisarATodas();
  });
}

(self as unknown as { onconnect: (e: MessageEvent) => void }).onconnect = (e) => {
  const puerto = e.ports[0];
  if (!puerto) return;
  control?.conectar(puerto);
  controlClave?.conectar(puerto);
  despacho.conectar(puerto);
};
