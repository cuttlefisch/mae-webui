# SPDX-License-Identifier: GPL-3.0-or-later
"""scripts/nombres-idp.py: los nombres del proveedor de identidad, con un authentik de mentira (las
páginas de /api/v3/core/users/ que se le piden). Solo biblioteca estándar."""
import importlib.util
import io
import json
import os
import stat
import tempfile
import unittest
import urllib.parse

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location("nombres_idp", os.path.join(RAIZ, "scripts", "nombres-idp.py"))
idp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(idp)

TOKEN = "token-de-prueba-que-no-sale"


class Respuesta:
    def __init__(self, datos):
        self.cuerpo = json.dumps(datos).encode()

    def read(self):
        return self.cuerpo

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def proveedor(paginas):
    """Un `abrir` de mentira: la página N de `paginas` (listas de usuarios); apunta lo que se pide."""
    pedidas = []

    def abrir(peticion):
        pedidas.append(peticion)
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(peticion.full_url).query)
        n = int(q["page"][0])
        return Respuesta({"pagination": {"next": n + 1 if n < len(paginas) else 0},
                          "results": paginas[n - 1]})
    return abrir, pedidas


def usuario(uid, nombre, ruta="mae-web-pruebas", username="u"):
    return {"uid": uid, "name": nombre, "username": username, "path": ruta}


class NombresDelProveedor(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.salida = os.path.join(self.d, "nombres.tsv")

    def tearDown(self):
        for f in os.listdir(self.d):
            os.remove(os.path.join(self.d, f))
        os.rmdir(self.d)

    def correr(self, paginas, *extra, url="http://localhost:9476"):
        abrir, pedidas = proveedor(paginas)
        rc = idp.main(["--url", url, "--salida", self.salida, *extra],
                      entrada=io.StringIO(TOKEN + "\n"), abrir=abrir)
        return rc, pedidas

    def test_todas_las_paginas_por_su_uid_y_solo_los_de_la_ruta(self):
        rc, pedidas = self.correr([[usuario("b" * 64, "Bea"), usuario("x" * 64, "Otro", ruta="otra")],
                                   [usuario("a" * 64, "Usuario 1")]], "--ruta", "mae-web-pruebas")
        self.assertEqual(rc, 0)
        with open(self.salida, encoding="utf-8") as f:
            self.assertEqual(f.read(), f"{'a' * 64}\tUsuario 1\n{'b' * 64}\tBea\n")
        self.assertEqual(len(pedidas), 2)
        self.assertEqual(stat.S_IMODE(os.stat(self.salida).st_mode), 0o600)

    def test_el_token_va_en_la_cabecera_y_en_ningun_otro_sitio(self):
        rc, pedidas = self.correr([[usuario("a" * 64, "Usuario 1")]])
        self.assertEqual(rc, 0)
        for p in pedidas:
            self.assertEqual(p.get_header("Authorization"), f"Bearer {TOKEN}")
            self.assertNotIn(TOKEN, p.full_url)
            self.assertEqual(p.get_method(), "GET")
        with open(self.salida, encoding="utf-8") as f:
            self.assertNotIn(TOKEN, f.read())

    def test_un_sujeto_dos_veces_es_un_error_y_no_escribe_nada(self):
        rc, _ = self.correr([[usuario("a" * 64, "Usuario 1")], [usuario("a" * 64, "Usuario 1")]])
        self.assertEqual(rc, 1)
        self.assertFalse(os.path.exists(self.salida))

    def test_http_solo_hacia_localhost(self):
        rc, pedidas = self.correr([[usuario("a" * 64, "Usuario 1")]], url="http://idp.ejemplo")
        self.assertEqual(rc, 1)
        self.assertEqual(pedidas, [])
        self.assertFalse(os.path.exists(self.salida))

    def test_sin_token_no_pide_nada(self):
        abrir, pedidas = proveedor([[usuario("a" * 64, "Usuario 1")]])
        rc = idp.main(["--url", "http://localhost:1", "--salida", self.salida], entrada=io.StringIO(""), abrir=abrir)
        self.assertEqual(rc, 2)
        self.assertEqual(pedidas, [])

    def test_no_pisa_un_fichero_que_ya_esta(self):
        with open(self.salida, "w", encoding="utf-8") as f:
            f.write("de antes\n")
        rc, _ = self.correr([[usuario("a" * 64, "Usuario 1")]])
        self.assertEqual(rc, 1)
        with open(self.salida, encoding="utf-8") as f:
            self.assertEqual(f.read(), "de antes\n")

    def test_un_nombre_con_tabulador_no_se_escribe(self):
        rc, _ = self.correr([[usuario("a" * 64, "Usuario 1\tMal")]])
        self.assertEqual(rc, 1)
        self.assertFalse(os.path.exists(self.salida))


if __name__ == "__main__":
    unittest.main()
