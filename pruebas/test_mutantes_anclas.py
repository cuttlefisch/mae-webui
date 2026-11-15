# SPDX-License-Identifier: GPL-3.0-or-later
"""Las anclas de las listas de mutantes (pruebas/mutar_*.py): cada una, exactamente una vez en su
fichero. Un ancla que ya no está (el código cambió debajo) o que está dos veces (no se sabe cuál se
cambia) no prueba nada, y sin esto solo se ve al correr la pasada entera, horas después. Corre con
las demás pruebas en Python (`python3 -m unittest discover -s pruebas`, también en la integración
continua): no hace falta nada más que el repositorio.

Las listas se leen sin importarlas (mutar_comprobar_enlaces.py corre sus mutantes al importarlo):
cada diccionario de nivel superior llamado M o M_<algo>, con ast. Una entrada es (fichero, ancla,
cambio, …), o (ancla, cambio) en una lista de un solo fichero (FICHERO_DE_LISTA). Solo biblioteca
estándar.
"""

import ast
import glob
import os
import shutil
import tempfile
import unittest

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Las listas de entradas (ancla, cambio): el fichero que mutan todas.
FICHERO_DE_LISTA = {"mutar_comprobar_enlaces.py:M": "scripts/comprobar-enlaces.py"}


def leer_listas(raiz):
    """({"<fichero>:<diccionario>": {nombre: (fichero, ancla, cambio)}}, problemas de las listas)."""
    listas, problemas = {}, []
    rutas = sorted(glob.glob(os.path.join(raiz, "pruebas", "mutar_*.py")))
    if not rutas:
        problemas.append("no hay ninguna lista de mutantes en pruebas/mutar_*.py")
    for ruta in rutas:
        base = os.path.basename(ruta)
        with open(ruta, encoding="utf-8") as fh:
            arbol = ast.parse(fh.read(), filename=base)
        vistos = 0
        for nodo in arbol.body:
            if not isinstance(nodo, ast.Assign) or not isinstance(nodo.value, ast.Dict):
                continue
            for destino in nodo.targets:
                if not (isinstance(destino, ast.Name)
                        and (destino.id == "M" or destino.id.startswith("M_"))):
                    continue
                vistos += 1
                lista = f"{base}:{destino.id}"
                # Un nombre repetido en el literal tapa en silencio a la entrada anterior.
                nombres = [ast.literal_eval(k) for k in nodo.value.keys]
                for n in sorted({n for n in nombres if nombres.count(n) > 1}):
                    problemas.append(f"{lista}: el mutante «{n}» está más de una vez")
                entradas = {}
                for nombre, valor in ast.literal_eval(nodo.value).items():
                    if len(valor) == 2:
                        fichero = FICHERO_DE_LISTA.get(lista)
                        if fichero is None:
                            problemas.append(f"{lista}: «{nombre}» no dice su fichero")
                            continue
                        entradas[nombre] = (fichero, valor[0], valor[1])
                    else:
                        entradas[nombre] = tuple(valor[:3])
                listas[lista] = entradas
        if vistos == 0:
            problemas.append(f"{base}: sin ningún diccionario M de mutantes")
    return listas, problemas


def problemas_de_anclas(listas, raiz):
    """Lo que no está bien en las anclas: una que no está exactamente una vez, o que no cambia nada."""
    problemas = []
    textos = {}
    for lista, entradas in sorted(listas.items()):
        for nombre, (fichero, ancla, cambio) in sorted(entradas.items()):
            if fichero not in textos:
                try:
                    with open(os.path.join(raiz, fichero), encoding="utf-8") as fh:
                        textos[fichero] = fh.read()
                except OSError:
                    textos[fichero] = None
            texto = textos[fichero]
            if texto is None:
                problemas.append(f"{lista}: «{nombre}»: no existe {fichero}")
                continue
            veces = texto.count(ancla)
            if veces != 1:
                problemas.append(f"{lista}: «{nombre}»: el ancla está {veces} veces en {fichero}")
            if ancla == cambio:
                problemas.append(f"{lista}: «{nombre}»: el cambio es igual que el ancla")
    return problemas


class Comprobador(unittest.TestCase):
    """La comprobación misma, con listas de mentira en un directorio aparte (sin el repositorio)."""

    def setUp(self):
        self.d = tempfile.mkdtemp(prefix="anclas-")
        os.makedirs(os.path.join(self.d, "pruebas"))
        os.makedirs(os.path.join(self.d, "src"))
        with open(os.path.join(self.d, "src", "a.ts"), "w", encoding="utf-8") as fh:
            fh.write("uno\ndos\ndos\n")

    def tearDown(self):
        shutil.rmtree(self.d)

    def lista(self, nombre, texto):
        with open(os.path.join(self.d, "pruebas", nombre), "w", encoding="utf-8") as fh:
            fh.write(texto)

    def problemas(self):
        listas, problemas = leer_listas(self.d)
        return problemas + problemas_de_anclas(listas, self.d)

    def test_un_ancla_una_vez_pasa(self):
        self.lista("mutar_x.py", 'M = {"bien": ("src/a.ts", "uno\\n", "1\\n")}\n')
        self.assertEqual(self.problemas(), [])

    def test_un_ancla_que_no_esta_falla(self):
        self.lista("mutar_x.py", 'M = {"ausente": ("src/a.ts", "tres", "3")}\n')
        self.assertEqual(self.problemas(),
                         ["mutar_x.py:M: «ausente»: el ancla está 0 veces en src/a.ts"])

    def test_un_ancla_dos_veces_falla(self):
        self.lista("mutar_x.py", 'M = {"doble": ("src/a.ts", "dos", "2")}\n')
        self.assertEqual(self.problemas(),
                         ["mutar_x.py:M: «doble»: el ancla está 2 veces en src/a.ts"])

    def test_un_fichero_que_no_existe_falla(self):
        self.lista("mutar_x.py", 'M = {"sin": ("src/b.ts", "uno", "1")}\n')
        self.assertEqual(self.problemas(), ["mutar_x.py:M: «sin»: no existe src/b.ts"])

    def test_un_cambio_que_no_cambia_nada_falla(self):
        self.lista("mutar_x.py", 'M = {"igual": ("src/a.ts", "uno", "uno")}\n')
        self.assertEqual(self.problemas(),
                         ["mutar_x.py:M: «igual»: el cambio es igual que el ancla"])

    def test_un_nombre_repetido_falla(self):
        self.lista("mutar_x.py", 'M = {"r": ("src/a.ts", "uno", "1"), "r": ("src/a.ts", "uno", "2")}\n')
        self.assertEqual(self.problemas(), ["mutar_x.py:M: el mutante «r» está más de una vez"])

    def test_cada_lista_M_y_M_algo_se_lee_y_sin_importarla(self):
        # Importarla correría sus mutantes (o fallaría): aquí, una que lanza al importarse.
        self.lista("mutar_x.py", 'raise SystemExit(3)\nM_OTRA = {"o": ("src/a.ts", "cuatro", "4")}\n'
                   'M = {"m": ("src/a.ts", "tres", "3")}\nN = {"n": ("src/a.ts", "nada", "0")}\n')
        self.assertEqual(self.problemas(),
                         ["mutar_x.py:M: «m»: el ancla está 0 veces en src/a.ts",
                          "mutar_x.py:M_OTRA: «o»: el ancla está 0 veces en src/a.ts"])

    def test_una_lista_de_un_fichero_sin_el_fichero_falla(self):
        self.lista("mutar_y.py", 'M = {"dos": ("uno", "1")}\n')
        self.assertEqual(self.problemas(), ["mutar_y.py:M: «dos» no dice su fichero"])

    def test_sin_listas_falla(self):
        self.assertEqual(self.problemas(), ["no hay ninguna lista de mutantes en pruebas/mutar_*.py"])


class ListasDelRepositorio(unittest.TestCase):
    def test_cada_ancla_de_cada_lista_esta_exactamente_una_vez(self):
        listas, problemas = leer_listas(RAIZ)
        # Las tres que hay hoy, por si el glob o el ast dejaran de verlas.
        self.assertTrue({"mutar_comprobar_enlaces.py:M", "mutar_demonio.py:M", "mutar_mae_org.py:M"}
                        <= set(listas), sorted(listas))
        self.assertEqual(problemas + problemas_de_anclas(listas, RAIZ), [])


if __name__ == "__main__":
    unittest.main()
