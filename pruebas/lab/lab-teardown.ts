// SPDX-License-Identifier: GPL-3.0-or-later
// Al acabar la prueba del laboratorio: que ningún secreto (la contraseña, la semilla TOTP, la frase de
// la copia) haya quedado en lo que Playwright guarda (test-results/). Si alguno está, se borra lo
// guardado y la prueba falla. No dice cuál ni dónde (decirlo lo repetiría); solo cuántos ficheros.
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { readLabConfig } from "./lab-env.ts";

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

export default function teardown(): void {
  const cfg = readLabConfig();
  const secrets = [cfg.password, cfg.totpSecretHex];
  const phrase = join(cfg.stateDir, "phrase");
  if (existsSync(phrase)) secrets.push(readFileSync(phrase, "utf8"));
  const hits = files("test-results").filter((f) => {
    const t = readFileSync(f).toString("latin1");
    return secrets.some((s) => s !== "" && t.includes(s));
  });
  if (hits.length > 0) {
    rmSync("test-results", { recursive: true, force: true });
    throw new Error(
      `un secreto quedó en ${String(hits.length)} fichero(s) de test-results: borrados`,
    );
  }
}
