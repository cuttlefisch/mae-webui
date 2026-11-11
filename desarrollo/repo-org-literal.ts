// SPDX-License-Identifier: GPL-3.0-or-later
// El repositorio de la prueba de la siembra (scripts/entorno.sh pruebas con MAE_WEB_SIEMBRA_ORG=1):
// los vectores de org-literal-v1 (pruebas/datos/org-literal-v1.json), cada uno en su fichero, en un
// commit con fecha fija. Los rechazos no: el plan no se aplica si rechaza algo.
//
//   node desarrollo/repo-org-literal.ts <directorio nuevo>
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FECHA_COMMIT = "2026-01-02T03:04:05Z";

interface Vector {
  f: string;
}

/** La ruta de cada vector en el repositorio (la misma que da la exportación). */
export function rutaDeVector(i: number): string {
  return `vectores/v${String(i + 1).padStart(2, "0")}.org`;
}

export function vectores(): Vector[] {
  const d = JSON.parse(
    readFileSync(new URL("../pruebas/datos/org-literal-v1.json", import.meta.url), "utf-8"),
  ) as { vectores: Vector[] };
  return d.vectores;
}

function principal(dir: string): void {
  mkdirSync(join(dir, "vectores"), { recursive: true });
  vectores().forEach((v, i) => {
    writeFileSync(join(dir, rutaDeVector(i)), v.f);
  });
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "prueba",
    GIT_AUTHOR_EMAIL: "prueba@ejemplo",
    GIT_COMMITTER_NAME: "prueba",
    GIT_COMMITTER_EMAIL: "prueba@ejemplo",
    GIT_AUTHOR_DATE: FECHA_COMMIT,
    GIT_COMMITTER_DATE: FECHA_COMMIT,
  };
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { env, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "vectores de org-literal-v1");
}

if (process.argv[1]?.endsWith("repo-org-literal.ts")) {
  const dir = process.argv[2];
  if (!dir) throw new Error("uso: node desarrollo/repo-org-literal.ts <directorio nuevo>");
  mkdirSync(dir);
  principal(dir);
}
