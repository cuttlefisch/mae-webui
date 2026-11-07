# SPDX-License-Identifier: GPL-3.0-or-later
"""Pruebas de scripts/comprobar-enlaces.py.

Cada prueba monta un repositorio git desechable con lo justo para un caso y ejecuta el script como
lo hace la integración continua (un proceso aparte, mirando el código de salida y la salida). Cada
una está pensada para caer si se quita el mecanismo que nombra; se comprueba rompiéndolo.

Solo biblioteca estándar: corre en la imagen python:3.13-alpine con git y nada más.
"""

import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                      "scripts", "comprobar-enlaces.py")


class Repo:
    """Un repositorio git temporal con ficheros escritos a mano."""

    def __init__(self, base):
        self.raiz = os.path.join(base, "repo")
        os.makedirs(self.raiz)
        subprocess.run(["git", "init", "-q", self.raiz], check=True)

    def escribir(self, rel, texto):
        ruta = os.path.join(self.raiz, rel)
        os.makedirs(os.path.dirname(ruta), exist_ok=True)
        with open(ruta, "w", encoding="utf-8") as fh:
            fh.write(texto)

    def comprobar(self):
        r = subprocess.run(
            [sys.executable, "-B", SCRIPT, "--raiz", self.raiz],
            capture_output=True, text=True,
        )
        return r.returncode, r.stdout + r.stderr


class ComprobarEnlaces(unittest.TestCase):

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.base = self._tmp.name
        self.repo = Repo(self.base)
        # Un destino que existe en casi todos los casos.
        self.repo.escribir("docs/destino.org",
                           "#+title: Destino\n\n* Un encabezado\n:PROPERTIES:\n"
                           ":CUSTOM_ID: ancla\n:ID: 1234-abcd\n:END:\n")

    def tearDown(self):
        self._tmp.cleanup()

    def assertPasa(self):
        codigo, salida = self.repo.comprobar()
        self.assertEqual(codigo, 0, salida)
        return salida

    def assertFalla(self, *fragmentos):
        codigo, salida = self.repo.comprobar()
        self.assertEqual(codigo, 1, salida)
        for f in fragmentos:
            self.assertIn(f, salida)
        return salida

    # --- file: -------------------------------------------------------------------------------

    def test_enlace_valido_pasa(self):
        self.repo.escribir("README.org", "[[file:docs/destino.org][destino]]\n")
        salida = self.assertPasa()
        self.assertIn("enlaces:      1", salida)

    def test_enlace_roto_falla_y_dice_donde(self):
        self.repo.escribir("README.org", "texto\n\nver [[file:docs/no-existe.org][esto]]\n")
        self.assertFalla("README.org:3:", "docs/no-existe.org", "no existe")

    def test_ruta_relativa_al_fichero_que_enlaza(self):
        # La misma cadena vale desde adrs/ y no desde la raíz.
        self.repo.escribir("adrs/0001.org", "[[file:../docs/destino.org]]\n")
        self.assertPasa()
        self.repo.escribir("README.org", "[[file:../docs/destino.org]]\n")
        self.assertFalla("README.org:1:", "sale del repositorio")

    def test_directorio_existente_pasa_e_inexistente_falla(self):
        self.repo.escribir("README.org", "[[file:docs/][docs]]\n")
        self.assertPasa()
        self.repo.escribir("README.org", "[[file:adrs/][adrs]]\n")
        self.assertFalla("adrs/", "no existe")

    def test_salir_del_repositorio_falla_aunque_exista(self):
        with open(os.path.join(self.base, "fuera.org"), "w", encoding="utf-8") as fh:
            fh.write("* fuera\n")
        self.repo.escribir("README.org", "[[file:../fuera.org]]\n")
        self.assertFalla("sale del repositorio")

    def test_ruta_absoluta_o_personal_falla(self):
        self.repo.escribir("README.org", f"[[file:{self.repo.raiz}/docs/destino.org]]\n")
        self.assertFalla("ruta absoluta")
        self.repo.escribir("README.org", "[[file:~/notas.org]]\n")
        self.assertFalla("ruta absoluta")

    def test_ruta_sin_esquema_se_comprueba(self):
        self.repo.escribir("README.org", "[[./docs/destino.org]]\n")
        self.assertPasa()
        self.repo.escribir("README.org", "[[./docs/otro.org]]\n")
        self.assertFalla("no existe")

    def test_fichero_ignorado_falla_aunque_exista(self):
        self.repo.escribir(".gitignore", "privado/\n")
        self.repo.escribir("privado/notas.org", "* notas\n")
        self.repo.escribir("README.org", "[[file:privado/notas.org]]\n")
        self.assertFalla("git lo ignora")

    def test_los_ficheros_ignorados_no_se_revisan(self):
        # Un .org ignorado con un enlace roto no es asunto de este repositorio.
        self.repo.escribir(".gitignore", "privado/\n")
        self.repo.escribir("privado/notas.org", "[[file:no-existe.org]]\n")
        self.repo.escribir("README.org", "[[file:docs/destino.org]]\n")
        self.assertPasa()

    # --- anclas --------------------------------------------------------------------------------

    def test_ancla_de_encabezado_en_otro_fichero(self):
        self.repo.escribir("README.org", "[[file:docs/destino.org::*Un encabezado]]\n")
        self.assertPasa()
        self.repo.escribir("README.org", "[[file:docs/destino.org::*Otro encabezado]]\n")
        self.assertFalla("Otro encabezado")

    def test_ancla_custom_id_en_otro_fichero(self):
        self.repo.escribir("README.org", "[[file:docs/destino.org::#ancla]]\n")
        self.assertPasa()
        self.repo.escribir("README.org", "[[file:docs/destino.org::#otra]]\n")
        self.assertFalla("CUSTOM_ID «otra»")

    def test_opcion_de_busqueda_no_comprobable_falla(self):
        self.repo.escribir("README.org", "[[file:docs/destino.org::42]]\n")
        self.assertFalla("no se puede comprobar")

    def test_ancla_en_un_fichero_que_no_es_org_falla(self):
        # Aunque el texto tenga algo con forma de encabezado: fuera de org no hay encabezados.
        self.repo.escribir("docs/notas.txt", "* Un encabezado\n")
        self.repo.escribir("README.org", "[[file:docs/notas.txt::*Un encabezado]]\n")
        self.assertFalla("solo se comprueba en ficheros .org")
        self.repo.escribir("README.org", "[[file:docs/::*Un encabezado]]\n")
        self.assertFalla("solo se comprueba en ficheros .org")

    def test_ancla_en_el_mismo_fichero(self):
        self.repo.escribir("README.org",
                           "* TODO [#A] Mi sección :etiqueta:\n\n[[*Mi sección]]\n")
        self.assertPasa()
        self.repo.escribir("README.org", "* Mi sección\n\n[[*Otra sección]]\n")
        self.assertFalla("Otra sección")

    # --- id: y otros tipos -----------------------------------------------------------------------

    def test_id_definido_pasa_e_inexistente_falla(self):
        self.repo.escribir("README.org", "[[id:1234-abcd][destino]]\n")
        self.assertPasa()
        self.repo.escribir("README.org", "[[id:no-definido][fuera]]\n")
        self.assertFalla("ningún fichero del repositorio define")

    def test_url_no_se_comprueba(self):
        self.repo.escribir("README.org", "[[https://example.org/no-existe][web]]\n")
        self.assertPasa()

    def test_tipo_desconocido_falla(self):
        self.repo.escribir("README.org", "[[docs/destino.org]]\n")
        self.assertFalla("tipo de enlace no reconocido")

    # --- lo que no es un enlace ------------------------------------------------------------------

    def test_verbatim_no_es_un_enlace(self):
        self.repo.escribir("README.org",
                           "| a | =[[id:X][d]]= → =[[X\\vert{}d]]= y ~[[file:nada.org]]~ |\n")
        self.assertPasa()

    def test_enlace_real_junto_a_verbatim_se_comprueba(self):
        self.repo.escribir("README.org", "=código= y [[file:docs/falta.org]]\n")
        self.assertFalla("docs/falta.org")

    def test_bloque_no_es_un_enlace(self):
        self.repo.escribir("README.org",
                           "#+begin_example\n[[file:nada.org]]\n#+end_example\n"
                           "[[file:docs/destino.org]]\n")
        self.assertPasa()
        # Y tras el bloque se vuelve a comprobar, con el número de línea correcto.
        self.repo.escribir("README.org",
                           "#+begin_src sh\n[[file:nada.org]]\n#+end_src\n[[file:falta.org]]\n")
        self.assertFalla("README.org:4:", "falta.org")

    def test_descripcion_partida_en_varias_lineas(self):
        self.repo.escribir("README.org", "[[file:docs/falta.org][una descripción\nen dos líneas]]\n")
        self.assertFalla("docs/falta.org")

    # --- casos límite de una revisión ------------------------------------------------------

    def test_bloque_sin_cerrar_falla(self):
        self.repo.escribir("README.org", "#+begin_example\n[[file:docs/falta.org]]\n")
        self.assertFalla("README.org:1:", "sin su #+end_example")

    def test_el_fin_de_bloque_tiene_que_ser_el_suyo(self):
        self.repo.escribir("README.org",
                           "#+begin_src sh\nx\n#+end_example\n[[file:docs/falta.org]]\n")
        self.assertFalla("sin su #+end_src")

    def test_bloque_en_mayusculas_no_es_un_enlace(self):
        self.repo.escribir("README.org", "#+BEGIN_SRC sh\n[[file:nada.org]]\n#+END_SRC\n")
        self.assertPasa()

    def test_bloque_de_cita_se_comprueba(self):
        self.repo.escribir("README.org", "#+begin_quote\n[[file:docs/falta.org]]\n#+end_quote\n")
        self.assertFalla("README.org:2:", "docs/falta.org")

    def test_anchura_fija_y_comentarios_no_son_enlaces(self):
        self.repo.escribir("README.org", ": [[file:nada.org]]\n# [[file:nada.org]]\n#\n:\n")
        self.assertPasa()

    def test_corchete_en_la_descripcion(self):
        self.repo.escribir("README.org", "[[file:docs/destino.org][ver [1] aquí]]\n")
        self.assertPasa()
        self.repo.escribir("README.org", "[[file:docs/falta.org][ver [1] aquí]]\n")
        self.assertFalla("docs/falta.org")

    def test_destino_con_corchete_escapado_se_comprueba(self):
        self.repo.escribir("README.org", "[[file:docs/fal\\]ta.org]]\n")
        self.assertFalla("docs/fal]ta.org", "no existe")

    def test_corchetes_que_no_forman_enlace_fallan(self):
        self.repo.escribir("README.org", "texto [[file:docs/destino.org sin cerrar\n")
        self.assertFalla("README.org:1:", "no forma un enlace")

    def test_enlace_sin_cerrar_no_se_traga_el_siguiente(self):
        self.repo.escribir("README.org",
                           "[[file:docs/destino.org][sin cerrar\n\n[[file:docs/falta.org]]\n")
        self.assertFalla("README.org:3:", "docs/falta.org", "no forma un enlace")

    def test_verbatim_no_cruza_celdas(self):
        self.repo.escribir("README.org", "| =a | [[file:docs/falta.org]] | b= |\n")
        self.assertFalla("docs/falta.org")

    def test_delimitadores_del_verbatim(self):
        # Sin espacio antes, el = no abre verbatim: el enlace se comprueba.
        self.repo.escribir("README.org", "a=b [[file:docs/falta.org]] c= d\n")
        self.assertFalla("docs/falta.org")
        # Un = seguido de letra no cierra: todo es verbatim hasta el último =.
        self.repo.escribir("README.org", "=a=b [[file:nada.org]] c =d=\n")
        self.assertPasa()

    def test_enlace_simbolico_que_sale_falla(self):
        with open(os.path.join(self.base, "fuera.org"), "w", encoding="utf-8") as fh:
            fh.write("* Secreto\n")
        os.symlink("../../fuera.org", os.path.join(self.repo.raiz, "docs", "enlace.org"))
        self.repo.escribir("README.org", "[[file:docs/enlace.org::*Secreto]]\n")
        self.assertFalla("enlace simbólico que sale del repositorio")

    def test_enlace_simbolico_roto_falla(self):
        os.symlink("no-existe.org", os.path.join(self.repo.raiz, "docs", "roto.org"))
        self.repo.escribir("README.org", "[[file:docs/roto.org]]\n")
        self.assertFalla("enlace simbólico roto")

    def test_fichero_borrado_sin_git_add(self):
        # Sigue en el índice, pero no existe: no rompe la ejecución y enlazarlo falla.
        self.repo.escribir("docs/viejo.org", "* viejo\n")
        subprocess.run(["git", "-C", self.repo.raiz, "add", "docs/viejo.org"], check=True)
        os.remove(os.path.join(self.repo.raiz, "docs", "viejo.org"))
        self.repo.escribir("README.org", "[[file:docs/destino.org]]\n")
        self.assertPasa()
        self.repo.escribir("README.org", "[[file:docs/viejo.org]]\n")
        self.assertFalla("no existe")

    def test_fichero_que_no_es_utf8_falla_sin_traza(self):
        with open(os.path.join(self.repo.raiz, "docs", "latin1.org"), "wb") as fh:
            fh.write("* Año\n".encode("latin-1"))
        salida = self.assertFalla("docs/latin1.org", "no es UTF-8")
        self.assertNotIn("Traceback", salida)

    def test_encabezados_con_palabras_y_contadores(self):
        self.repo.escribir("README.org",
                           "#+TODO: NEXT(n) | HECHO\n* NEXT Siguiente\n* HECHO Cerrado\n"
                           "* DONE Hecho\n* COMMENT Oculto\n* Tareas [1/2]\n* Avance [50%]\n\n"
                           "[[*Siguiente]] [[*Cerrado]] [[*Hecho]] [[*Oculto]] [[*Tareas]] "
                           "[[*Avance]]\n")
        self.assertPasa()

    def test_ancla_del_mismo_fichero_con_file_vacio(self):
        self.repo.escribir("README.org", "* Aquí\n\n[[file:::*Aquí]]\n")
        self.assertPasa()
        self.repo.escribir("README.org", "* Aquí\n\n[[file:::*Allí]]\n")
        self.assertFalla("Allí")

    def test_file_vacio_falla(self):
        self.repo.escribir("README.org", "[[file:]]\n")
        self.assertFalla("ruta vacía")

    def test_barra_final_en_un_fichero_falla(self):
        self.repo.escribir("README.org", "[[file:docs/destino.org/]]\n")
        self.assertFalla("acaba en /")

    def test_id_dentro_de_un_bloque_no_es_una_definicion(self):
        self.repo.escribir("README.org",
                           "#+begin_example\n:ID: oculto-1\n#+end_example\n[[id:oculto-1]]\n")
        self.assertFalla("define ese :ID:")

    def test_enlace_a_la_raiz(self):
        self.repo.escribir("adrs/0001.org", "[[file:..][raíz]]\n")
        self.assertPasa()

    def test_ancla_en_un_directorio_acabado_en_org_falla(self):
        self.repo.escribir("raro.org/dentro.txt", "x\n")
        self.repo.escribir("README.org", "[[file:raro.org::*Algo]]\n")
        self.assertFalla("solo se comprueba en ficheros .org")

    def test_enlaces_entre_angulos_y_sueltos(self):
        self.repo.escribir("README.org",
                           "ver <file:docs/destino.org> y file:docs/destino.org, o id:1234-abcd.\n")
        self.assertPasa()
        self.repo.escribir("README.org", "ver <file:docs/falta.org>\n")
        self.assertFalla("docs/falta.org")
        self.repo.escribir("README.org", "ver file:docs/falta.org.\n")
        self.assertFalla("[[file:docs/falta.org]]")

    # --- invocación ------------------------------------------------------------------------------

    def test_sin_ficheros_org_falla(self):
        vacio = Repo(os.path.join(self.base, "otro"))
        r = subprocess.run([sys.executable, "-B", SCRIPT, "--raiz", vacio.raiz],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertIn("raíz equivocada", r.stdout)


if __name__ == "__main__":
    unittest.main()
