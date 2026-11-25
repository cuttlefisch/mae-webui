// SPDX-License-Identifier: GPL-3.0-or-later
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  {
    ignores: [
      "node_modules/",
      "vendor/",
      "test-results/",
      "playwright-report/",
      ".cache/",
      "dist-editor/",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.browser, ...globals.node },
    },
  },
  // Los ficheros de configuración de la raíz, sin tipos: con ellos, eslint cargaría el programa
  // entero de tsconfig.json (todo el repositorio), y no cabe en la memoria de un trabajo de CI.
  // tsc --noEmit los comprueba igual.
  { files: ["*.js", "*.ts"], ...tseslint.configs.disableTypeChecked },
);
