import importlib.util
import unittest
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "comprobar_adrs", Path(__file__).resolve().parent.parent / "scripts" / "comprobar-adrs.py"
)
ca = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ca)


def adr(estado, prosa=None, linea=True):
    cabecera = f"#+title: ADR\n#+ESTADO_ADR: {estado}\n" if linea else "#+title: ADR\n"
    return f"{cabecera}\n* Estado\n\n{prosa if prosa is not None else estado + ', 2026-11-07.'}\n\n* Contexto\n\nx\n"


def fila(num, estado):
    return f"| [[file:{num}-a.org][{num}]] | Decisión | {estado} |"


def indice(*filas, sin_adr=""):
    cuerpo = "\n".join(["| ADR | Decisión | Estado |", "|---+---+---|", *filas])
    return f"#+title: ADR\n\n{cuerpo}\n" + (f"\n* Números sin ADR\n\n{sin_adr}\n" if sin_adr else "")


class ComprobarAdrs(unittest.TestCase):
    def test_todo_cuadra(self):
        adrs = {"0001-a.org": adr("Propuesta"), "0002-a.org": adr("Aceptada en parte")}
        i = indice(fila("0001", "Propuesta"), fila("0002", "Aceptada en parte: la capa escrita"))
        self.assertEqual(ca.comprobar(i, adrs), [])

    def test_la_fila_dice_otro_estado(self):
        # El caso del 22/12: la fila de 0020 decía «Propuesta» y el ADR, «Aceptada».
        adrs = {"0001-a.org": adr("Aceptada")}
        errores = ca.comprobar(indice(fila("0001", "Propuesta (enmienda 3)")), adrs)
        self.assertEqual(len(errores), 1)
        self.assertIn("0001-a.org", errores[0])
        self.assertIn("Propuesta (enmienda 3)", errores[0])

    def test_aceptada_no_vale_por_aceptada_en_parte(self):
        adrs = {"0001-a.org": adr("Aceptada", prosa="Aceptada en parte: la dirección.")}
        self.assertEqual(len(ca.comprobar(indice(fila("0001", "Aceptada en parte: la dirección")), adrs)), 1)
        adrs = {"0001-a.org": adr("Aceptada en parte")}
        self.assertEqual(len(ca.comprobar(indice(fila("0001", "Aceptada (en conversación)")), adrs)), 1)

    def test_un_estado_que_solo_empieza_igual_no_vale(self):
        adrs = {"0001-a.org": adr("Aceptada")}
        self.assertEqual(len(ca.comprobar(indice(fila("0001", "Aceptadas")), adrs)), 1)

    def test_sin_linea_o_con_un_estado_desconocido(self):
        sin = ca.comprobar(indice(fila("0001", "Propuesta")), {"0001-a.org": adr("Propuesta", linea=False)})
        self.assertTrue(any("falta la línea" in e for e in sin))
        rara = ca.comprobar(indice(fila("0001", "Hecha")), {"0001-a.org": adr("Hecha")})
        self.assertTrue(any("estado desconocido" in e for e in rara))

    def test_la_linea_contradice_la_prosa(self):
        adrs = {"0001-a.org": adr("Decidida", prosa="Propuesta, 2026-11-07.")}
        errores = ca.comprobar(indice(fila("0001", "Decidida")), adrs)
        self.assertEqual(len(errores), 1)
        self.assertIn("sección «Estado»", errores[0])

    def test_adr_sin_fila_y_fila_sin_adr(self):
        errores = ca.comprobar(indice(fila("0002", "Propuesta")), {"0001-a.org": adr("Propuesta")})
        self.assertTrue(any("0001-a.org no tiene fila" in e for e in errores))
        self.assertTrue(any("0002-a.org, que no existe" in e for e in errores))

    def test_un_hueco_sin_explicar_falla_y_explicado_pasa(self):
        adrs = {"0001-a.org": adr("Propuesta"), "0003-a.org": adr("Propuesta")}
        filas = (fila("0001", "Propuesta"), fila("0003", "Propuesta"))
        errores = ca.comprobar(indice(*filas), adrs)
        self.assertEqual(len(errores), 1)
        self.assertIn("0002", errores[0])
        self.assertEqual(ca.comprobar(indice(*filas, sin_adr="- *0002* — no se escribió."), adrs), [])

    def test_explicado_como_hueco_pero_existe(self):
        adrs = {"0001-a.org": adr("Propuesta")}
        errores = ca.comprobar(indice(fila("0001", "Propuesta"), sin_adr="- *0001* — x"), adrs)
        self.assertEqual(len(errores), 1)
        self.assertIn("pero el ADR existe", errores[0])

    def test_el_arbol_de_verdad_cuadra(self):
        raiz = Path(__file__).resolve().parent.parent / "adrs"
        adrs = {p.name: p.read_text(encoding="utf8") for p in raiz.glob("*.org") if ca.FICHERO.match(p.name)}
        self.assertEqual(ca.comprobar((raiz / "README.org").read_text(encoding="utf8"), adrs), [])


if __name__ == "__main__":
    unittest.main()
