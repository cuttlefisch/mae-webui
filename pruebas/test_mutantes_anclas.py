# SPDX-License-Identifier: GPL-3.0-or-later
"""Las anclas de las listas de mutantes (pruebas/mutar_*.py): cada una, exactamente una vez en su
fichero. Un ancla que ya no está (el código cambió debajo) o que está dos veces (no se sabe cuál se
cambia) no prueba nada, y sin esto solo se ve al correr la pasada entera, horas después. Corre con
las demás pruebas en Python (`python3 -m unittest discover -s pruebas`, también en la integración
continua): no hace falta nada más que el repositorio.

Las listas se leen sin importarlas, con ast: cada diccionario de nivel superior llamado M o M_<algo>.
Una entrada es (fichero, ancla, cambio, …), o (ancla, cambio, …) en una lista de un solo fichero
(FICHERO_DE_LISTA). En las listas que nombran la prueba que guarda cada mutante (CON_PRUEBA: el
corredor solo corre esa), la prueba también tiene que existir: si no, el mutante no prueba nada.
Solo biblioteca estándar.
"""

import ast
import glob
import os
import shutil
import tempfile
import unittest

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Las listas de entradas (ancla, cambio, …): el fichero que mutan todas.
FICHERO_DE_LISTA = {"mutar_comprobar_enlaces.py:M": "scripts/comprobar-enlaces.py"}
# Las listas cuyas entradas nombran su prueba: (posición en la entrada, fichero de pruebas por omisión
# si la prueba es solo «Clase.prueba», o None si es «fichero.py:Clase.prueba»).
CON_PRUEBA = {"mutar_comprobar_enlaces.py:M": (2, "test_comprobar_enlaces.py"),
              "mutar_comprobar_enlaces.py:M_PRUEBAS": (3, None)}


def leer_listas(raiz, pruebas=None):
    """({"<fichero>:<diccionario>": {nombre: (fichero, ancla, cambio)}}, problemas de las listas).
    Con `pruebas` (un dict), deja en él {lista: {nombre: «fichero.py:Clase.prueba»}} de CON_PRUEBA."""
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
                    if lista in FICHERO_DE_LISTA:
                        entradas[nombre] = (FICHERO_DE_LISTA[lista], valor[0], valor[1])
                    elif len(valor) == 2:
                        problemas.append(f"{lista}: «{nombre}» no dice su fichero")
                        continue
                    else:
                        entradas[nombre] = tuple(valor[:3])
                    if lista in CON_PRUEBA and pruebas is not None:
                        i, por_omision = CON_PRUEBA[lista]
                        prueba = valor[i] if len(valor) > i else None
                        if prueba and por_omision and ":" not in prueba:
                            prueba = f"{por_omision}:{prueba}"
                        pruebas.setdefault(lista, {})[nombre] = prueba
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
        # Dos nombres para el mismo cambio en el mismo sitio: uno de los dos no prueba nada más.
        por_cambio = {}
        for nombre, entrada in sorted(entradas.items()):
            por_cambio.setdefault(tuple(entrada), []).append(nombre)
        for nombres in por_cambio.values():
            if len(nombres) > 1:
                problemas.append(f"{lista}: el mismo cambio en el mismo sitio, con dos nombres: "
                                 + ", ".join(f"«{n}»" for n in nombres))
    return problemas


def problemas_de_pruebas(pruebas, raiz):
    """Lo que no está bien en las pruebas nombradas: una que falta, o que no existe en su fichero de
    pruebas/ (una clase con ese método, leídas con ast)."""
    problemas, metodos = [], {}
    for lista, nombres in sorted(pruebas.items()):
        for nombre, prueba in sorted(nombres.items()):
            fichero, _, ident = (prueba or "").partition(":")
            clase, _, metodo = ident.partition(".")
            if not (fichero and clase and metodo):
                problemas.append(f"{lista}: «{nombre}» no nombra su prueba (fichero.py:Clase.prueba)")
                continue
            if fichero not in metodos:
                try:
                    with open(os.path.join(raiz, "pruebas", fichero), encoding="utf-8") as fh:
                        arbol = ast.parse(fh.read())
                    metodos[fichero] = {(c.name, f.name) for c in arbol.body
                                        if isinstance(c, ast.ClassDef) for f in c.body
                                        if isinstance(f, ast.FunctionDef)}
                except OSError:
                    metodos[fichero] = None
            if metodos[fichero] is None:
                problemas.append(f"{lista}: «{nombre}»: no existe pruebas/{fichero}")
            elif (clase, metodo) not in metodos[fichero]:
                problemas.append(f"{lista}: «{nombre}»: no existe la prueba {prueba}")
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
        pruebas = {}
        listas, problemas = leer_listas(self.d, pruebas)
        return problemas + problemas_de_anclas(listas, self.d) + problemas_de_pruebas(pruebas, self.d)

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

    def test_el_mismo_cambio_con_dos_nombres_falla(self):
        self.lista("mutar_x.py", 'M = {"a": ("src/a.ts", "uno", "1"), "b": ("src/a.ts", "uno", "1"),'
                   ' "c": ("src/a.ts", "uno", "2")}\n')
        self.assertEqual(self.problemas(),
                         ["mutar_x.py:M: el mismo cambio en el mismo sitio, con dos nombres: «a», «b»"])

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

    def test_la_prueba_nombrada_tiene_que_existir(self):
        self.lista("test_comprobar_enlaces.py", "class C:\n    def test_si(self):\n        pass\n")
        self.lista("mutar_comprobar_enlaces.py",
                   'M = {"bien": ("uno", "1", "C.test_si"), "no": ("uno", "2", "C.test_no"),\n'
                   '     "sin": ("uno", "3")}\n'
                   'M_PRUEBAS = {"p": ("src/a.ts", "uno\\n", "1", "test_comprobar_enlaces.py:C.test_si"),\n'
                   '             "q": ("src/a.ts", "uno", "1", "test_q.py:C.test_si")}\n')
        os.makedirs(os.path.join(self.d, "scripts"))
        with open(os.path.join(self.d, "scripts", "comprobar-enlaces.py"), "w") as fh:
            fh.write("uno\n")
        self.assertEqual(self.problemas(), [
            "mutar_comprobar_enlaces.py:M: «no»: no existe la prueba test_comprobar_enlaces.py:C.test_no",
            "mutar_comprobar_enlaces.py:M: «sin» no nombra su prueba (fichero.py:Clase.prueba)",
            "mutar_comprobar_enlaces.py:M_PRUEBAS: «q»: no existe pruebas/test_q.py"])

    def test_sin_listas_falla(self):
        self.assertEqual(self.problemas(), ["no hay ninguna lista de mutantes en pruebas/mutar_*.py"])


class ListasDelRepositorio(unittest.TestCase):
    def test_cada_ancla_de_cada_lista_esta_exactamente_una_vez(self):
        pruebas = {}
        listas, problemas = leer_listas(RAIZ, pruebas)
        # Las que hay hoy, por si el glob o el ast dejaran de verlas.
        self.assertTrue({"mutar_comprobar_enlaces.py:M", "mutar_comprobar_enlaces.py:M_PRUEBAS",
                         "mutar_demonio.py:M", "mutar_mae_org.py:M"} <= set(listas), sorted(listas))
        self.assertEqual(set(pruebas), set(CON_PRUEBA))
        self.assertEqual(problemas + problemas_de_anclas(listas, RAIZ)
                         + problemas_de_pruebas(pruebas, RAIZ), [])


if __name__ == "__main__":
    unittest.main()
