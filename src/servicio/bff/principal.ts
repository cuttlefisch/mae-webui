// SPDX-License-Identifier: GPL-3.0-or-later
// El servidor en producción (docs/despliegue.org): la configuración, del entorno y de ficheros
// (configuracion.ts); HTTP sin TLS, detrás del proxy que lo pone. El de desarrollo es otro
// (desarrollo/bff.ts: TLS propio, puertos y secretos de la máquina).
//
//   node src/servicio/bff/principal.ts
//
// Con SIGTERM (o SIGINT): deja de aceptar, cierra los WebSocket del editor (1001) y las conexiones sin
// petición, espera a las que están a medias y sale con 0 (parada.ts: los plazos, y salir con 1 si no
// acaba). Sale con 2 si la configuración no vale, y con 1 si no puede escuchar.
// Al registro, solo líneas de estado: nada de la configuración que sea secreto, nada de una petición.
import { ConfiguracionInvalida, leerConfiguracion, leerConTope, resumen } from "./configuracion.ts";
import { crearParada } from "./parada.ts";
import { createServer } from "node:http";
import { crearServidor } from "./servidor.ts";

function arrancar(): void {
  let c;
  try {
    c = leerConfiguracion(process.env, leerConTope);
  } catch (e) {
    if (!(e instanceof ConfiguracionInvalida)) throw e;
    console.error(`servidor: ${e.message}`);
    process.exit(2);
  }
  let creado;
  try {
    creado = crearServidor(c.opciones);
  } catch (e) {
    // Los mensajes de crearServidor son nuestros, sin el secreto (la carpeta del editor, una opción).
    console.error(`servidor: no arranca: ${e instanceof Error ? e.message : "error"}`);
    process.exit(2);
  }
  const { servidor, cerrar, cuentasFinales, atenderInterno } = creado;
  servidor.on("error", (e: NodeJS.ErrnoException) => {
    console.error(`servidor: no se puede escuchar: ${e.code ?? e.name}`);
    process.exit(1);
  });
  // El puerto interno (la salud y las métricas), y después el público. Si el interno no se puede abrir,
  // sale con 1: una plataforma que vigila un puerto que no está daría al servidor por caído.
  const escucharPublico = () => {
    servidor.listen(c.escucha.puerto, c.escucha.direccion, () => {
      console.log(resumen(c));
    });
  };
  if (c.interno !== undefined && atenderInterno !== null) {
    const interno = createServer(atenderInterno);
    interno.on("error", (e: NodeJS.ErrnoException) => {
      console.error(`servidor: no se puede escuchar (interno): ${e.code ?? e.name}`);
      process.exit(1);
    });
    interno.listen(c.interno.puerto, c.interno.direccion, escucharPublico);
  } else escucharPublico();
  const parar = crearParada(servidor, cerrar, {
    salir: (codigo) => {
      cuentasFinales();
      process.exit(codigo);
    },
    registro: (linea) => {
      console.log(linea);
    },
  });
  process.on("SIGTERM", () => {
    parar("SIGTERM");
  });
  process.on("SIGINT", () => {
    parar("SIGINT");
  });
}

arrancar();
