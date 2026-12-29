// SPDX-License-Identifier: GPL-3.0-or-later
// scripts/comprobar-duenos.py contra el demonio de verdad: que lee lo que imprime el
// `kb member list` de MAE, y no solo las listas de pruebas/test_comprobar_duenos.py. El guion llama a
// mae-daemon con `docker exec`, en el contenedor del demonio en marcha (la lista, por su socket de
// operador). La KB sembrada (`kb seed`) es del demonio; la de prueba (KB_DEMO, `kb/share`), de editor-a:
// una dueña persona de verdad.
//
// Hace falta la siembra (MAE_WEB_SIEMBRA_ORG=1): con `npm run test:duenos`.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { huellaDemonio, huellaEditor, KB_DEMO, RAIZ } from "../../desarrollo/entorno.ts";

const run = promisify(execFile);
const contenedor = process.env["MAE_WEB_CONTENEDOR_DEMONIO"] ?? "";
const KB = process.env["MAE_WEB_SIEMBRA_KB"] ?? "org-literal";
/** mae-daemon en el contenedor, con la configuración y los datos con los que corre (arrancar.sh). */
const MAE_DAEMON = [
  ...["docker", "exec", contenedor, "mae-daemon"],
  ...[
    "--config",
    "/run/mae/daemon.toml",
    "--data-dir",
    "/datos/kb",
    "--socket",
    "/run/mae/kb.sock",
  ],
];

async function mae(...orden: string[]): Promise<string> {
  const [programa = "", ...args] = [...MAE_DAEMON, ...orden];
  return (await run(programa, args, { timeout: 60_000 })).stdout;
}

/** El guion entero: su código de salida y sus líneas. */
async function comprobar(
  esperado: string,
  ...kbs: string[]
): Promise<{ codigo: unknown; lineas: string[] }> {
  const args = [
    ...["-I", join(RAIZ, "scripts", "comprobar-duenos.py"), "--esperado", esperado],
    ...kbs.flatMap((kb) => ["--kb", kb]),
    ...["--", ...MAE_DAEMON],
  ];
  const r = await run("python3", args, { timeout: 60_000 }).then(
    ({ stdout }): { codigo: unknown; stdout: string } => ({ codigo: 0, stdout }),
    (e: unknown) => {
      const { code, stdout } = e as { code?: unknown; stdout?: string };
      return { codigo: code, stdout: stdout ?? "" };
    },
  );
  return { codigo: r.codigo, lineas: r.stdout.split("\n").filter((l) => l !== "") };
}

const pasa = (kb: string) => `PASA  ${kb}: la dueña es el demonio y sólo él`;
const fallaDueña = (kb: string, dueña: string, esperado: string) =>
  `FALLA ${kb}: la dueña es ${dueña}, no el demonio (${esperado})`;

describe.skipIf(!process.env["MAE_WEB_SIEMBRA_DIR"])(
  "comprobar-duenos.py contra el demonio de verdad",
  { timeout: 180_000 },
  () => {
    let demonio = "";
    beforeAll(async () => {
      // Como lo haría un operador: «fingerprint» de `mae-daemon identity` (ya tiene identidad: no
      // genera ninguna).
      demonio = /fingerprint:\s*(\S+)/.exec(await mae("identity"))?.[1] ?? "";
      expect(demonio).toBe(huellaDemonio());
    });

    it("la KB sembrada, del demonio: PASA y sale con 0", async () => {
      expect(await comprobar(demonio, KB)).toEqual({ codigo: 0, lineas: [pasa(KB)] });
    });

    it("con otra huella esperada (la de editor-a): FALLA por cada KB, y sale con 1", async () => {
      const otra = huellaEditor("editor-a");
      expect(otra).not.toBe(demonio);
      expect(await comprobar(otra, KB)).toEqual({
        codigo: 1,
        lineas: [fallaDueña(KB, demonio, otra)],
      });
    });

    it("una KB cuya dueña es una persona: FALLA, y la del demonio sigue en PASA", async () => {
      expect(await comprobar(demonio, KB, KB_DEMO)).toEqual({
        codigo: 1,
        lineas: [pasa(KB), fallaDueña(KB_DEMO, huellaEditor("editor-a"), demonio)],
      });
    });

    it("después de dar de alta a una persona como editora, sigue en PASA", async () => {
      const persona = huellaEditor("editor-b");
      const quien = ["--kb-id", KB, "--member", persona];
      await mae("kb", "member", "add", ...quien, "--role", "editor", "--label", "editor-b");
      try {
        // El alta está en la lista que lee el guion: el PASA es con ella dentro.
        expect((await mae("kb", "member", "list", "--kb-id", KB)).split("\n")).toContain(
          `editor ${persona}`,
        );
        expect(await comprobar(demonio, KB)).toEqual({ codigo: 0, lineas: [pasa(KB)] });
      } finally {
        await mae("kb", "member", "remove", ...quien);
      }
    });
  },
);
