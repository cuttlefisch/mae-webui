import importlib.util
import unittest
from datetime import date
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "comprobar_estado", Path(__file__).resolve().parent.parent / "scripts" / "comprobar-estado.py"
)
ce = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ce)

COMMIT = date(2026, 12, 21)


def doc(fecha):
    return f"#+title: x\n#+ESTADO: {fecha} — texto\n\ncuerpo\n"


class ComprobarEstado(unittest.TestCase):
    def test_al_dia(self):
        self.assertIsNone(ce.comprobar("d.org", doc("2026-12-21"), COMMIT))

    def test_siete_dias_exactos_pasa(self):
        self.assertIsNone(ce.comprobar("d.org", doc("2026-12-14"), COMMIT))

    def test_ocho_dias_falla_y_nombra_fichero_y_fechas(self):
        e = ce.comprobar("d.org", doc("2026-12-13"), COMMIT)
        self.assertIsNotNone(e)
        for trozo in ("d.org", "2026-12-13", "2026-12-21"):
            self.assertIn(trozo, e)

    def test_falta_la_linea(self):
        self.assertIn("falta", ce.comprobar("d.org", "#+title: x\nEstado: fase 0\n", COMMIT))

    def test_fecha_ilegible(self):
        self.assertIn("no se entiende", ce.comprobar("d.org", doc("ayer"), COMMIT))
        self.assertIn("no se entiende", ce.comprobar("d.org", doc("2026-13-45"), COMMIT))

    def test_fecha_posterior_al_commit(self):
        self.assertIn("posterior", ce.comprobar("d.org", doc("2026-12-22"), COMMIT))

    def test_el_limite_es_siete(self):
        self.assertEqual(ce.MAX_ATRASO_DIAS, 7)


if __name__ == "__main__":
    unittest.main()
