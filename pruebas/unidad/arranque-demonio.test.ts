// SPDX-License-Identifier: GPL-3.0-or-later
// Los orígenes que desarrollo/demonio/arrancar.sh escribe en la configuración del demonio
// (ws_allowed_origins, de MAE_WEB_ORIGENES_WS): solo http://127.0.0.1:PUERTO y http://localhost:PUERTO,
// con el puerto de 1 a 65535 sin cero delante; con cualquier otra cosa, el arranque para sin escribir
// la configuración. Corre como en la imagen: con el /bin/sh de su base (dash, en Debian), en la imagen
// base fijada (desarrollo/fijado.env), sin red, de solo lectura y sin capacidades. mae-daemon es un
// sustituto que no hace nada: aquí se mira solo lo de antes.
//
// Necesita Docker (sin él, como en la integración continua, se salta). El guion y la configuración
// son los de esta copia, montados: un mutante de arrancar.sh lo mata esto, sin construir la imagen.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const desarrollo = new URL("../../desarrollo/", import.meta.url);
const BASE_IMAGE = /^BASE_IMAGE=(\S+)$/m.exec(
  readFileSync(new URL("fijado.env", desarrollo), "utf8"),
)?.[1];
const CONFIGURACION = readFileSync(new URL("demonio/daemon.toml", desarrollo), "utf8");
const hayDocker =
  spawnSync("docker", ["version", "--format", "{{.Server.Version}}"], {
    stdio: "ignore",
    timeout: 20_000,
  }).status === 0;

const ADMITIDOS: [string, string[]][] = [
  [
    "http://127.0.0.1:5179 http://localhost:5179",
    ["http://127.0.0.1:5179", "http://localhost:5179"],
  ],
  ["http://127.0.0.1:1", ["http://127.0.0.1:1"]],
  [
    "  http://localhost:65535\thttp://127.0.0.1:9 ",
    ["http://localhost:65535", "http://127.0.0.1:9"],
  ],
];
const NEGADOS = [
  // Un origen de más metido en la lista TOML, y otro host detrás de una «@».
  'http://127.0.0.1:5","http://evil.example:80',
  "http://localhost:1@evil:80",
  "http://127.0.0.1.evil.example:5179",
  "http://localhost.evil.example:5179",
  "http://127.0.0.1:5179/",
  "http://127.0.0.1:5179/ruta",
  "HTTP://127.0.0.1:5179",
  "http://LOCALHOST:5179",
  "https://127.0.0.1:5179",
  "http://127.0.0.2:5179",
  "http://127.0.0.1",
  "http://127.0.0.1:",
  "http://127.0.0.1:05179",
  "http://127.0.0.1:0",
  "http://127.0.0.1:00",
  "http://127.0.0.1:65536",
  "http://127.0.0.1:99999",
  "http://127.0.0.1:123456",
  "http://127.0.0.1:99999999999999999999",
  'http://127.0.0.1:5179"',
  "http://127.0.0.1:5179'",
  "http://127.0.0.1:51\\79",
  "http://127.0.0.1:5179|x",
  "http://127.0.0.1:5179&x",
  "http://127.0.0.1:5179]",
  "http://127.0.0.1:5179#",
  "http://127.0.0.1:+5179",
  "http://127.0.0.1:-1",
  "http://127.0.0.1:*",
  // Uno bueno no salva a otro malo.
  "http://127.0.0.1:5179 http://evil.example:5179",
  // Sin ningún origen (vacía, o solo espacios).
  "",
  "   ",
];

const TEMPORALES = new URL("../../.cache/pruebas/", import.meta.url).pathname;
mkdirSync(TEMPORALES, { recursive: true, mode: 0o700 });
const dir = mkdtempSync(join(TEMPORALES, "arranque-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Resultado {
  codigo: string;
  error: string;
  /** La configuración que escribió, si la escribió. */
  toml: string | undefined;
}

/** Un mae-daemon que no hace nada: `identity` deja la clave pública que arrancar.sh copia. */
const SUSTITUTO = `#!/bin/sh
case " $* " in
  *" identity "*) : > /datos/identidad/id_ed25519.pub ;;
  *" authorize "*) echo "authorize inesperado" >&2; exit 1 ;;
esac
exit 0
`;

/** Cada caso, en el mismo contenedor, uno detrás de otro y con /run/mae y /datos vacíos. */
const GUION = `set -u
readlink -f /bin/sh > /prueba/r/sh
n=0
while IFS= read -r caso; do
  n=$((n + 1))
  rm -rf /run/mae/* /datos/* /publico/*
  MAE_WEB_ORIGENES_WS=$caso PATH=/prueba/bin:$PATH sh /prueba/arrancar.sh \\
    > /prueba/r/$n.salida 2> /prueba/r/$n.error
  echo $? > /prueba/r/$n.codigo
  if [ -f /run/mae/daemon.toml ]; then cp /run/mae/daemon.toml /prueba/r/$n.toml; fi
done < /prueba/casos.txt
`;

function correr(casos: string[]): { sh: string; resultados: Resultado[] } {
  // El contenedor corre sin capacidades (--cap-drop ALL): con Docker sin raíz, su root es el dueño de
  // estos ficheros; con Docker con raíz (el de la CI), no, y sin CAP_DAC_OVERRIDE no leería una carpeta
  // 0700 ni escribiría en ella. La de los resultados, abierta; la de arriba sigue 0700 (TEMPORALES).
  chmodSync(dir, 0o755);
  mkdirSync(join(dir, "bin"), { recursive: true });
  mkdirSync(join(dir, "r"), { recursive: true });
  chmodSync(join(dir, "r"), 0o777);
  copyFileSync(new URL("demonio/arrancar.sh", desarrollo), join(dir, "arrancar.sh"));
  writeFileSync(join(dir, "daemon.toml"), CONFIGURACION);
  writeFileSync(join(dir, "autorizadas.txt"), "");
  writeFileSync(join(dir, "bin", "mae-daemon"), SUSTITUTO);
  chmodSync(join(dir, "bin", "mae-daemon"), 0o755);
  writeFileSync(join(dir, "guion.sh"), GUION);
  writeFileSync(join(dir, "casos.txt"), casos.map((c) => `${c}\n`).join(""));
  const r = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges:true",
      "--tmpfs",
      "/run/mae",
      "--tmpfs",
      "/datos",
      "--tmpfs",
      "/publico",
      "-v",
      `${dir}:/prueba:z`,
      "-v",
      `${join(dir, "daemon.toml")}:/etc/mae-web/daemon.toml:ro,z`,
      "-v",
      `${join(dir, "autorizadas.txt")}:/identidades/autorizadas.txt:ro,z`,
      "--entrypoint",
      "/bin/sh",
      String(BASE_IMAGE),
      "/prueba/guion.sh",
    ],
    { encoding: "utf8", timeout: 120_000 },
  );
  expect(r.status, r.stderr).toBe(0);
  const leer = (f: string) => readFileSync(join(dir, "r", f), "utf8");
  return {
    sh: leer("sh").trim(),
    resultados: casos.map((_, i) => {
      const n = String(i + 1);
      return {
        codigo: leer(`${n}.codigo`).trim(),
        error: leer(`${n}.error`),
        toml: existsSync(join(dir, "r", `${n}.toml`)) ? leer(`${n}.toml`) : undefined,
      };
    }),
  };
}

describe.skipIf(!hayDocker)("arrancar.sh: los orígenes de /ws, con dash", () => {
  it("solo 127.0.0.1 y localhost con un puerto de 1 a 65535; lo demás para el arranque", () => {
    expect(BASE_IMAGE).toMatch(/^debian:[\w.-]+@sha256:[0-9a-f]{64}$/);
    expect(CONFIGURACION.split("\n").filter((l) => l === "ws_allowed_origins = []")).toHaveLength(
      1,
    );
    const casos = [...ADMITIDOS.map(([c]) => c), ...NEGADOS];
    const { sh, resultados } = correr(casos);
    // El /bin/sh de la imagen, el que corre arrancar.sh (ENTRYPOINT ["/bin/sh", …]).
    expect(sh).toBe("/usr/bin/dash");
    ADMITIDOS.forEach(([caso, lista], i) => {
      const r = resultados[i];
      expect(r?.codigo, `${caso}: ${r?.error ?? ""}`).toBe("0");
      // La configuración, igual byte a byte salvo la línea de los orígenes.
      expect(r?.toml, caso).toBe(
        CONFIGURACION.replace(
          "ws_allowed_origins = []\n",
          `ws_allowed_origins = [${lista.map((o) => `"${o}"`).join(", ")}]\n`,
        ),
      );
    });
    NEGADOS.forEach((caso, i) => {
      const r = resultados[ADMITIDOS.length + i];
      expect(r?.codigo, `«${caso}» se admitió`).not.toBe("0");
      expect(r?.toml, `«${caso}» llegó a la configuración`).toBeUndefined();
      expect(r?.error, caso).toMatch(/origen no admitido|ningún origen|falta MAE_WEB_ORIGENES_WS/);
    });
  }, 120_000);
});
