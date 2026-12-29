"""scripts/comprobar-duenos.py: la dueña de cada KB es el demonio, y ninguna persona lo es.

Las listas son las que imprime `kb member list` de MAE 0.14.330 (member_cli.rs, `listing`): «owner  <huella>» y
después «<papel:<6> <huella>». La orden de verdad se sustituye por un guion que imprime una de ellas.
"""
import importlib.util
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GUION = os.path.join(RAIZ, "scripts", "comprobar-duenos.py")
spec = importlib.util.spec_from_file_location("comprobar_duenos", GUION)
cd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cd)

DEMONIO = "SHA256:" + "D" * 43
PERSONA = "SHA256:" + "p" * 43
OTRA = "SHA256:" + "o" * 43


def lista(dueña, *filas):
    """Como `listing` de MAE: la dueña con dos espacios; cada otra fila, con el papel a 6."""
    return "\n".join([f"owner  {dueña}", *(f"{p:<6} {h}" for p, h in filas)]) + "\n"


class Revisar(unittest.TestCase):
    def test_el_demonio_dueño_y_personas_editoras_pasa(self):
        self.assertEqual(cd.revisar(lista(DEMONIO, ("editor", PERSONA), ("viewer", OTRA)), DEMONIO), [])

    def test_una_persona_dueña_falla(self):
        p = cd.revisar(lista(PERSONA, ("editor", OTRA)), DEMONIO)
        self.assertEqual(len(p), 1)
        self.assertIn(PERSONA, p[0])

    def test_una_segunda_fila_owner_falla(self):
        # MAE la imprime a propósito («an owner row with any other role is a state worth seeing»).
        p = cd.revisar(lista(DEMONIO, ("owner", PERSONA)), DEMONIO)
        self.assertEqual(p, [f"otra dueña: {PERSONA}"])

    def test_vacía_falla(self):
        self.assertTrue(cd.revisar("", DEMONIO))
        self.assertTrue(cd.revisar("\n\n", DEMONIO))

    def test_una_línea_que_no_se_entiende_falla(self):
        # Si MAE cambia el formato, se dice: nunca se da por buena una lista que no se ha leído.
        p = cd.revisar(lista(DEMONIO) + "owner: " + PERSONA + " (pending)\n", DEMONIO)
        self.assertTrue(p)

    def test_la_primera_fila_no_es_la_dueña_falla(self):
        self.assertTrue(cd.revisar(f"editor {PERSONA}\nowner  {DEMONIO}\n", DEMONIO))
        # También si la primera fila es del demonio con otro papel: lo que falla es que no sea «owner».
        p = cd.revisar(f"editor {DEMONIO}\n", DEMONIO)
        self.assertEqual(len(p), 1)
        self.assertIn("la primera fila no es la dueña", p[0])

    def test_un_papel_que_mae_no_imprime_falla(self):
        # Dos palabras, como una fila, pero no un papel de MAE: ni «Owner», ni «owner:», ni un aviso.
        for fila in (f"Owner {PERSONA}", f"owner: {PERSONA}", "WARNING: truncated"):
            p = cd.revisar(lista(DEMONIO) + fila + "\n", DEMONIO)
            self.assertEqual(len(p), 1, fila)
            self.assertIn("papel que MAE no imprime", p[0])

    def test_con_crlf_se_lee_igual(self):
        self.assertEqual(cd.revisar(lista(DEMONIO, ("editor", PERSONA)).replace("\n", "\r\n"), DEMONIO), [])


class Orden(unittest.TestCase):
    """El guion entero, con una orden que imprime la lista de cada KB (o falla)."""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="duenos-")
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.falso = os.path.join(self.dir, "mae-daemon")
        listas = {
            "buena": lista(DEMONIO, ("editor", PERSONA)),
            "mala": lista(PERSONA),
            # Una lista buena, pero la orden sale con 1: no vale.
            "buena-pero-falla": lista(DEMONIO),
        }
        with open(self.falso, "w") as f:
            f.write("#!/usr/bin/env python3\nimport sys\n")
            f.write(f"L = {listas!r}\n")
            # mae-daemon kb member list --kb-id <id>
            f.write("a = sys.argv[1:]\n")
            f.write("assert a[:4] == ['kb', 'member', 'list', '--kb-id'], a\n")
            f.write("k = a[4]\n")
            f.write("if k not in L:\n    print('error: no such KB', file=sys.stderr); sys.exit(1)\n")
            f.write("print(L[k], end='')\n")
            f.write("if k == 'buena-pero-falla':\n    sys.exit(1)\n")
        os.chmod(self.falso, stat.S_IRWXU)

    def correr(self, *args):
        return subprocess.run(
            [sys.executable, GUION, *args, "--", self.falso], capture_output=True, text=True, check=False
        )

    def test_todas_bien_sale_0(self):
        r = self.correr("--esperado", DEMONIO, "--kb", "buena")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("PASA  buena", r.stdout)

    def test_una_mal_sale_1_y_la_nombra(self):
        r = self.correr("--esperado", DEMONIO, "--kb", "buena", "--kb", "mala")
        self.assertEqual(r.returncode, 1)
        self.assertIn("PASA  buena", r.stdout)
        self.assertIn("FALLA mala", r.stdout)

    def test_la_orden_que_falla_es_un_fallo(self):
        r = self.correr("--esperado", DEMONIO, "--kb", "no-existe")
        self.assertEqual(r.returncode, 1)
        self.assertIn("FALLA no-existe", r.stdout)

    def test_una_lista_buena_con_la_orden_fallida_es_un_fallo(self):
        r = self.correr("--esperado", DEMONIO, "--kb", "buena-pero-falla")
        self.assertEqual(r.returncode, 1)
        self.assertIn("FALLA buena-pero-falla", r.stdout)

    def test_una_orden_que_no_existe_es_un_fallo_y_sigue_con_las_demás(self):
        r = subprocess.run(
            [sys.executable, GUION, "--esperado", DEMONIO, "--kb", "a", "--kb", "b", "--",
             os.path.join(self.dir, "no-hay-tal")],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(r.returncode, 1, r.stderr)
        self.assertIn("FALLA a", r.stdout)
        self.assertIn("FALLA b", r.stdout)
        self.assertNotIn("Traceback", r.stderr)

    def test_una_orden_colgada_es_un_fallo(self):
        # En proceso, con un tope pequeño: la orden de verdad no acabaría nunca.
        lento = os.path.join(self.dir, "lento")
        with open(lento, "w") as f:
            # Tarda más que el tope y después imprime una lista buena: sin el tope, pasaría.
            f.write(f"#!/bin/sh\nsleep 5\nprintf 'owner  {DEMONIO}\\n'\n")
        os.chmod(lento, stat.S_IRWXU)
        antes = cd.TIEMPO_MAX_S
        cd.TIEMPO_MAX_S = 1
        try:
            from io import StringIO
            from contextlib import redirect_stdout
            salida = StringIO()
            with redirect_stdout(salida):
                rc = cd.main(["--esperado", DEMONIO, "--kb", "x", "--", lento])
        finally:
            cd.TIEMPO_MAX_S = antes
        self.assertEqual(rc, 1)
        self.assertIn("FALLA x", salida.getvalue())

    def test_sin_huella_o_huella_mal_formada_sale_2(self):
        self.assertEqual(self.correr("--kb", "buena").returncode, 2)
        self.assertEqual(self.correr("--esperado", "SHA256:corta", "--kb", "buena").returncode, 2)

    def test_sin_kb_sale_2(self):
        self.assertEqual(self.correr("--esperado", DEMONIO).returncode, 2)


if __name__ == "__main__":
    unittest.main()
