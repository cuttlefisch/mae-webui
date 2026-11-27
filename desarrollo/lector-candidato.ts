// SPDX-License-Identifier: GPL-3.0-or-later
// El lector a través del servidor (src/servicio/bff/lector.ts) delante de un demonio de desarrollo,
// con UN token fijo en lugar de la sesión: para la batería de paridad en modo candidato (pide como
// pedirá el servidor: el token del lado del servidor, nunca en el navegador). Solo de desarrollo:
// escucha en 127.0.0.1, y el token lo lee de un fichero (nunca de la línea de órdenes ni del entorno).
//
//   node desarrollo/lector-candidato.ts --demonio https://localhost:<p> --token <fichero> --puerto <n>
//
// Con un demonio de certificado propio: NODE_EXTRA_CA_CERTS=<su cert.pem>.
import { readFileSync, statSync } from "node:fs";
import { crearLector } from "../src/servicio/bff/lector.ts";

const arg = (n: string): string => {
  const i = process.argv.indexOf(`--${n}`);
  const v = i < 0 ? undefined : process.argv[i + 1];
  if (v === undefined || v.startsWith("--")) {
    console.error(`falta --${n}`);
    process.exit(2);
  }
  return v;
};

const fichero = arg("token");
// Que nadie más lo pueda leer: si el fichero lo puede leer otro usuario, no se usa.
if ((statSync(fichero).mode & 0o077) !== 0) {
  console.error("el fichero del token lo pueden leer otros: chmod 600");
  process.exit(2);
}
const token = readFileSync(fichero, "utf8").trim();
if (token === "") {
  console.error("el fichero del token está vacío");
  process.exit(2);
}
const puerto = Number(arg("puerto"));
const lector = crearLector({
  demonio: new URL(arg("demonio")),
  sesionDe: () => ({ token: () => Promise.resolve(token) }),
  entrar: "/_/entrar",
  sesion: "/_/",
});
lector.listen(puerto, "127.0.0.1", () => {
  console.log(`lector: http://127.0.0.1:${String(puerto)}`);
});
for (const s of ["SIGINT", "SIGTERM"] as const)
  process.on(s, () => {
    lector.close(() => process.exit(0));
  });
