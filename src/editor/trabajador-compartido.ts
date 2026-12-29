// SPDX-License-Identifier: GPL-3.0-or-later
// El SharedWorker del editor (ADR-0004): uno por navegador, editor y KB (su nombre lo dice). Dueño del
// único socket y del Y.Doc de cada nodo; las pestañas se conectan por su puerto (despacho.ts). El
// socket va al demonio por C, en el mismo origen (conector.ts). Los tokens y tickets de C se quedan
// aquí: nunca van a una pestaña.
//
// La fuente de los tickets la elige la configuración (identidad.ts), nunca la URL: con «servidor», la
// sesión del servidor (sesion-servidor.ts: su cookie; los tickets de /_/ws/ticket y /ws, sin token en
// el navegador); si no, la de desarrollo (el servidor de Vite), que solo existe al servir.
import { clavesDelNavegador, dispositivoDelLlavero } from "./clave-dispositivo.ts";
import wasmUrl from "../../vendor/mae-crypto/mae_crypto_wasm.wasm?url";
import { unaVez } from "../comun/una-vez.ts";
import { cargarMaeCrypto } from "../mae-crypto/cargar.ts";
import { type AvisoDispositivo, ControlClave } from "./clave-trabajador.ts";
import { conectorPara } from "./conector.ts";
import { Despachador } from "./despacho.ts";
import { identidad } from "./identidad.ts";
import { Llavero } from "./llavero.ts";
import { ProveedorMae } from "./proveedor.ts";
import { ControlSesion } from "./sesion.ts";
import { FirmaDelDemonio, SesionDelServidor } from "./sesion-servidor.ts";
import {
  type FuenteDeTicket,
  type FuenteDeToken,
  fuenteDeTokenDesarrollo,
  avisandoAlAcabar,
  RUTA_WS_SERVIDOR,
  ticketsDelServidor,
} from "./transporte-c.ts";

const config = identidad();
// La clave guardada en este dispositivo (clave-dispositivo.ts), si este navegador tiene dónde.
const almacenClaves = clavesDelNavegador();
const origen = self.location.origin;
let fuente: ((editor: string, origen: string) => FuenteDeToken) | undefined;
let tickets: (() => FuenteDeTicket) | undefined;
let control: ControlSesion | undefined;
let sesion: SesionDelServidor | undefined;
let llavero: Llavero | undefined;
/** Si el demonio exige firmar (session/hello; vale para todas sus KB). */
const firmaDelDemonio = new FirmaDelDemonio();
if (config.tipo === "servidor") {
  sesion = new SesionDelServidor(origen);
  control = new ControlSesion(sesion, origen);
  // Un ticket que dice que la sesión ya no está (401, o una negativa terminal) olvida la clave.
  tickets = () =>
    avisandoAlAcabar(ticketsDelServidor(origen), () => {
      llavero?.olvidar("sesion");
    });
  // La clave para editar (llavero.ts): una instancia de mae-crypto nueva por cada vez que se abre, de
  // los bytes del WASM (públicos: se traen una vez), con su huella comprobada (cargar.ts). Se abre
  // sola de la clave guardada en este dispositivo (ADR-0017, enmienda del 2026-12-04): la del
  // principal de session/hello, nunca otra.
  const bytes = unaVez(() =>
    fetch(wasmUrl).then(async (r) => {
      if (!r.ok) throw new Error(`no se pudo traer mae-crypto (${String(r.status)})`);
      return r.arrayBuffer();
    }),
  );
  const s = sesion;
  llavero = new Llavero({
    cargar: async () => cargarMaeCrypto(await bytes()),
    principal: () => despacho.principal,
    ...(almacenClaves === undefined
      ? {}
      : {
          // Solo bajo la cuenta de la sesión de ahora: si cambió mientras, no se guarda.
          dispositivo: dispositivoDelLlavero(almacenClaves, () => s.cuenta),
        }),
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
              debe: () => firmaDelDemonio.debe(sesion?.debeFirmar(c.kb)),
              firmar: (o) => llavero.firmar(o),
              firmarManifiesto: (o) => llavero.firmarManifiesto(o),
              signRollback: (o) => llavero.signRollback(o),
              alCerrar: (codigo, huella) => {
                if (codigo === 4410) llavero.revocada(huella);
                else llavero.olvidar(codigo === 4403 ? "principal" : "sesion");
              },
              alPrincipal: (h) => {
                llavero.principal(h);
                controlClave?.principalDelHello(h);
                // El proveedor guarda la huella (o termina, si es otra) justo después, sin esperar nada:
                // se mira entonces.
                queueMicrotask(() => controlClave?.siCambiaPrincipal());
              },
              // El demonio la exige (session/hello): firma, y la barra de la clave se muestra.
              alFirmaRequerida: (r) => {
                if (firmaDelDemonio.poner(r)) controlClave?.avisarATodas();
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
  // Lo que se guarda o se borra en este dispositivo, a los SharedWorker de las otras KB (cada KB tiene
  // el suyo, con su llavero): una clave borrada no sigue abierta en ninguno. Del mismo origen; un
  // mensaje de otro sitio del origen solo puede hacer que se olvide o se vuelva a buscar.
  const canal =
    typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("mae-web-claves");
  controlClave = new ControlClave(
    ll,
    () => despacho.principal,
    () => {
      const kb = despacho.kb;
      return firmaDelDemonio.enKb(kb === undefined ? undefined : s.firmaEn(kb));
    },
    // Sin almacén en este navegador, sin clave guardada: solo la copia y la frase.
    almacenClaves === undefined
      ? undefined
      : {
          almacen: almacenClaves,
          cuenta: () => s.cuenta,
          avisar: (m) => {
            canal?.postMessage(m);
          },
        },
    // Tras vincular (o al llegar el alta): la sesión con el demonio, otra vez (Despachador.reconectar).
    () => despacho.intentarReconectar(),
  );
  const cc = controlClave;
  canal?.addEventListener("message", (e: MessageEvent) => {
    const m = e.data as Partial<AvisoDispositivo> | null;
    if ((m?.t === "borrada" || m?.t === "guardada") && typeof m.huella === "string")
      cc.deOtro({ t: m.t, huella: m.huella });
  });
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
