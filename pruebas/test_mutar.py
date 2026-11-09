# SPDX-License-Identifier: GPL-3.0-or-later
"""Pruebas de lo que hace barato al corredor de mutantes sin que pruebe menos (pruebas/mutar_mae_org.py,
que también usa pruebas/mutar_demonio.py): la foto de la copia de trabajo, la línea base de pruebas
que pasan, los ficheros de prueba que mataron a un mutante y la elección con --desde.

Cada prueba está pensada para caer si se quita el mecanismo que nombra; se comprueba rompiéndolo.
Solo biblioteca estándar.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mutar_mae_org as base  # noqa: E402


class Foto(unittest.TestCase):
    """Cada mutante sale de la foto que se hizo al empezar, no de la copia de trabajo viva."""

    def setUp(self):
        self.raiz = tempfile.mkdtemp(prefix="raiz-")
        self.tmp = tempfile.mkdtemp(prefix="copias-")
        self.antes = (base.RAIZ, os.environ.get("TMPDIR"))
        base.RAIZ = self.raiz
        os.environ["TMPDIR"] = self.tmp
        os.makedirs(os.path.join(self.raiz, "node_modules"))
        os.makedirs(os.path.join(self.raiz, "src"))
        for rel, texto in (("src/a.ts", "uno\n"), ("pruebas.test.ts", "prueba\n")):
            with open(os.path.join(self.raiz, rel), "w", encoding="utf-8") as fh:
                fh.write(texto)
        subprocess.run(["git", "init", "-q", self.raiz], check=True)
        with open(os.path.join(self.raiz, ".gitignore"), "w", encoding="utf-8") as fh:
            fh.write("node_modules\n")

    def tearDown(self):
        base.quitar_instantanea()
        base.RAIZ = self.antes[0]
        if self.antes[1] is None:
            os.environ.pop("TMPDIR", None)
        else:
            os.environ["TMPDIR"] = self.antes[1]
        subprocess.run(["rm", "-rf", self.raiz, self.tmp], check=True)

    def test_lo_que_cambia_despues_de_la_foto_no_llega_a_las_copias(self):
        base.instantanea()
        # Mientras corre: se edita un fichero y se borra una prueba en la copia de trabajo.
        with open(os.path.join(self.raiz, "src/a.ts"), "w", encoding="utf-8") as fh:
            fh.write("dos\n")
        os.remove(os.path.join(self.raiz, "pruebas.test.ts"))
        d = base.copia()
        with open(os.path.join(d, "src/a.ts"), encoding="utf-8") as fh:
            self.assertEqual(fh.read(), "uno\n")
        self.assertTrue(os.path.exists(os.path.join(d, "pruebas.test.ts")))
        self.assertTrue(os.path.islink(os.path.join(d, "node_modules")))

    def test_sin_foto_no_hay_copia(self):
        with self.assertRaises(RuntimeError):
            base.copia()


class LineaBase(unittest.TestCase):
    def setUp(self):
        base.LINEA_BASE.clear()

    def test_menos_pruebas_que_pasan_que_sin_mutar_es_un_error(self):
        self.assertIsNone(base.menos_pruebas("unidad", 300))  # sin mutar: la apunta
        self.assertIsNone(base.menos_pruebas("unidad", 300))
        self.assertIn("pasaron 299", base.menos_pruebas("unidad", 299))
        self.assertIsNone(base.menos_pruebas("navegador", 26))


class QuienLoMato(unittest.TestCase):
    def test_los_ficheros_que_cayeron_de_vitest_y_playwright(self):
        d = tempfile.mkdtemp(prefix="copia-")
        self.addCleanup(subprocess.run, ["rm", "-rf", d], check=True)
        with open(os.path.join(d, "vitest-relacionadas.json"), "w", encoding="utf-8") as fh:
            json.dump({"testResults": [
                {"name": os.path.join(d, "pruebas/unidad/a.test.ts"),
                 "assertionResults": [{"status": "failed"}]},
                {"name": os.path.join(d, "pruebas/unidad/b.test.ts"),
                 "assertionResults": [{"status": "passed"}]},
            ]}, fh)
        with open(os.path.join(d, "playwright.json"), "w", encoding="utf-8") as fh:
            json.dump({"suites": [{"suites": [{"specs": [
                {"file": "entorno/editor.spec.ts", "tests": [{"status": "unexpected"}]},
                {"file": "otro.spec.ts", "tests": [{"status": "expected"}]},
            ]}]}]}, fh)
        self.assertEqual(base.ficheros_que_caen(d),
                         ["navegador:editor.spec.ts", "pruebas/unidad/a.test.ts"])


class Elegir(unittest.TestCase):
    M = {
        "uno": ("src/a.ts", "x", "y"),
        "dos": ("src/b.ts", "x", "y"),
        "tres": ("src/c.ts", "x", "y"),
        "cuatro": ("src/d.ts", "x", "y"),
        "nuevo": ("src/e.ts", "x", "y"),
    }

    def setUp(self):
        self.registro = os.path.join(tempfile.mkdtemp(prefix="registro-"), "m.json")
        with open(self.registro, "w", encoding="utf-8") as fh:
            json.dump({"uno": ["pruebas/unidad/a.test.ts"], "dos": ["pruebas/unidad/b.test.ts"],
                       "tres": ["navegador:editor.spec.ts"], "cuatro": ["pruebas/unidad/d.test.ts"]},
                      fh)
        self.antes = base.cambiados_desde

    def tearDown(self):
        base.cambiados_desde = self.antes

    def elegir(self, cambios, argv=("--desde", "origin/main")):
        base.cambiados_desde = lambda ref: set(cambios)
        return base.elegir(list(argv), self.M, self.registro)

    def test_sin_desde_todos_o_los_nombrados(self):
        self.assertEqual(base.elegir([], self.M, self.registro), list(self.M))
        self.assertEqual(base.elegir(["dos"], self.M, self.registro), ["dos"])

    def test_el_fichero_mutado_cambio(self):
        self.assertEqual(self.elegir({"src/a.ts"}), ["uno", "nuevo"])

    def test_cambio_la_prueba_que_lo_mato(self):
        self.assertEqual(self.elegir({"pruebas/unidad/b.test.ts"}), ["dos", "nuevo"])

    def test_cambio_la_prueba_de_navegador_que_lo_mato(self):
        self.assertEqual(self.elegir({"pruebas/navegador/entorno/editor.spec.ts"}),
                         ["tres", "nuevo"])

    def test_sin_registro_siempre(self):
        self.assertEqual(self.elegir(set()), ["nuevo"])

    def test_algo_global_los_corre_todos(self):
        for global_ in ("package-lock.json", "pruebas/comun/demonio-falso.ts",
                        "pruebas/mutar_demonio.py", "desarrollo/semilla.ts"):
            self.assertEqual(self.elegir({global_}), list(self.M), global_)

    def test_desde_con_nombres_solo_entre_esos(self):
        self.assertEqual(self.elegir({"src/a.ts"}, ["--desde", "x", "uno", "dos"]), ["uno"])


if __name__ == "__main__":
    unittest.main()
