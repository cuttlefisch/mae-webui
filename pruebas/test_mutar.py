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

    def test_que_deje_de_pasar_una_prueba_de_sin_mutar_es_un_error(self):
        self.assertIsNone(base.menos_pruebas("unidad", {"a", "b", "c"}))  # sin mutar: la apunta
        self.assertIsNone(base.menos_pruebas("unidad", {"a", "b", "c"}))
        self.assertIn("no pasaron 1", base.menos_pruebas("unidad", {"a", "b"}))
        # Una que desaparece y otra que aparece: el número es el mismo, pero falta una.
        self.assertIn("p. ej. c", base.menos_pruebas("unidad", {"a", "b", "d"}))
        self.assertIsNone(base.menos_pruebas("navegador", {"x"}))

    def test_las_pruebas_que_pasaron_en_los_informes(self):
        d = "/copia"
        v = {"testResults": [{"name": "/copia/pruebas/unidad/a.test.ts", "assertionResults": [
            {"status": "passed", "fullName": "g uno"}, {"status": "failed", "fullName": "g dos"},
            {"status": "skipped", "fullName": "g tres"}]}]}
        self.assertEqual(base.pasaron_vitest(v, d), {"pruebas/unidad/a.test.ts › g uno"})
        p = {"suites": [{"title": "", "specs": [], "suites": [{"title": "grupo", "specs": [
            {"file": "e.spec.ts", "title": "t", "tests": [
                {"status": "expected", "projectName": "chromium"},
                {"status": "skipped", "projectName": "firefox"}]}]}]}]}
        self.assertEqual(base.pasaron_playwright(p), {"e.spec.ts › grupo › t [chromium]"})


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
    # Asesinos que existen en el árbol (asesino_vale los comprueba de verdad).
    M = {
        "uno": ("src/a.ts", "x", "y"),
        "dos": ("src/b.ts", "x", "y"),
        "tres": ("src/c.ts", "x", "y"),
        "cuatro": ("src/d.ts", "x", "y"),
        "nuevo": ("src/e.ts", "x", "y"),
        "vacio": ("src/f.ts", "x", "y"),
        "perdido": ("src/g.ts", "x", "y"),
    }
    REGISTRO = {"uno": ["pruebas/unidad/almacen.test.ts"], "dos": ["pruebas/unidad/editor.test.ts"],
                "tres": ["navegador:editor.spec.ts"], "cuatro": ["pruebas/unidad/lista-kb.test.ts"],
                "vacio": [], "perdido": ["pruebas/unidad/no-existe.test.ts"]}
    # Sin registro, vacío o con un asesino que ya no está: siempre.
    SIEMPRE = ["nuevo", "vacio", "perdido"]

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="registro-")
        self.registro = os.path.join(self.dir, "m.json")
        with open(self.registro, "w", encoding="utf-8") as fh:
            json.dump(self.REGISTRO, fh)
        self.antes = base.cambiados_desde

    def tearDown(self):
        base.cambiados_desde = self.antes
        subprocess.run(["rm", "-rf", self.dir], check=True)

    def elegir(self, cambios, argv=("--desde", "origin/main")):
        base.cambiados_desde = lambda ref: set(cambios)
        return base.elegir(list(argv), self.M, self.registro)

    def test_sin_desde_todos_o_los_nombrados(self):
        self.assertEqual(base.elegir([], self.M, self.registro), list(self.M))
        self.assertEqual(base.elegir(["dos"], self.M, self.registro), ["dos"])

    def test_sin_cambios_solo_los_que_no_tienen_un_registro_que_sirva(self):
        self.assertEqual(self.elegir(set()), self.SIEMPRE)

    def test_el_fichero_mutado_cambio(self):
        self.assertEqual(self.elegir({"src/a.ts"}), ["uno"] + self.SIEMPRE)

    def test_cambio_la_prueba_que_lo_mato(self):
        self.assertEqual(self.elegir({"pruebas/unidad/editor.test.ts"}), ["dos"] + self.SIEMPRE)

    def test_cambio_la_prueba_de_navegador_que_lo_mato(self):
        self.assertEqual(self.elegir({"pruebas/navegador/entorno/editor.spec.ts"}),
                         ["tres"] + self.SIEMPRE)

    def test_algo_comun_los_corre_todos(self):
        for comun in ("package-lock.json", "vite.config.ts", "playwright.config.ts",
                      "pruebas/comun/demonio-falso.ts", "pruebas/mutar_demonio.py",
                      "desarrollo/semilla.ts", "pruebas/unidad/maeorg.ts",
                      "pruebas/navegador/comun.ts", "pruebas/datos/id-cliente-kb/README.org"):
            self.assertEqual(self.elegir({comun}), list(self.M), comun)

    def test_cada_entrada_comun_existe(self):
        for g in base.GLOBALES:
            ruta = os.path.join(base.RAIZ, g)
            existe = os.path.exists(ruta) or any(
                f.startswith(os.path.basename(g)) for f in os.listdir(os.path.dirname(ruta)))
            self.assertTrue(existe, g)

    def test_desde_con_nombres_solo_entre_esos(self):
        self.assertEqual(self.elegir({"src/a.ts"}, ["--desde", "x", "uno", "dos"]), ["uno"])

    def test_argumentos_que_no_valen(self):
        for argv in (["--desde"], ["--desde", "--otro"], ["no-existe"]):
            with self.assertRaises(base.Uso, msg=str(argv)):
                base.leer_argumentos(argv, self.M)


class Registro(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="registro-")
        self.registro = os.path.join(self.dir, "sub", "m.json")

    def tearDown(self):
        subprocess.run(["rm", "-rf", self.dir], check=True)

    def leer(self):
        return base.leer_json(self.registro) or {}

    def test_apuntar_y_olvidar(self):
        base.apuntar_matanza(self.registro, "uno", ["pruebas/unidad/almacen.test.ts"])
        self.assertEqual(self.leer(), {"uno": ["pruebas/unidad/almacen.test.ts"]})
        # Un mutante que no sale MUERTO pierde su registro: la siguiente pasada con --desde lo corre.
        base.olvidar_matanza(self.registro, "uno")
        self.assertEqual(self.leer(), {})

    def test_sin_asesinos_no_queda_registro(self):
        base.apuntar_matanza(self.registro, "uno", ["pruebas/unidad/almacen.test.ts"])
        base.apuntar_matanza(self.registro, "uno", [])
        self.assertEqual(self.leer(), {})

    def test_la_ultima_linea_dice_que_se_corrio_y_como(self):
        M = {"a": ("f", "x", "y"), "b": ("g", "x", "y")}
        for argv, modo in (([], "pasada entera"), (["a"], "nombrados"),
                           (["--desde", "origin/main"], "--desde origin/main"),
                           (["--desde", "origin/main", "a"], "--desde origin/main")):
            self.assertEqual(base.leer_argumentos(argv, M)[2], modo, argv)
        self.assertEqual(base.final([], 1, 336, "nombrados"),
                         "vivos o con error: [] (1 de 336 mutantes; nombrados)")
        self.assertEqual(base.final(["x"], 336, 336, "pasada entera"),
                         "vivos o con error: ['x'] (336 de 336 mutantes; pasada entera)")


class MutarOlvida(unittest.TestCase):
    """mutar(), en los dos corredores: un mutante que no sale MUERTO (VIVO, o su fragmento ya no está)
    pierde su registro, y la siguiente pasada con --desde lo corre."""

    def probar(self, modulo, correr_falso):
        dir_ = tempfile.mkdtemp(prefix="mutar-")
        self.addCleanup(subprocess.run, ["rm", "-rf", dir_], check=True)
        registro = os.path.join(dir_, "m.json")
        base.escribir_registro(registro, {"vivo": ["pruebas/unidad/almacen.test.ts"],
                                          "sin fragmento": ["pruebas/unidad/almacen.test.ts"]})

        def copia():
            d = tempfile.mkdtemp(prefix="copia-", dir=dir_)
            with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
                fh.write("uno\n")
            return d

        antes = {k: getattr(modulo, k) for k in ("M", "REGISTRO", "copia", "correr")}
        modulo.M = {"vivo": ("f.txt", "uno", "dos"), "sin fragmento": ("f.txt", "nada", "x")}
        modulo.REGISTRO = registro
        modulo.copia = copia
        modulo.correr = correr_falso
        try:
            malos = modulo.mutar(["vivo", "sin fragmento"])
        finally:
            for k, v in antes.items():
                setattr(modulo, k, v)
        self.assertEqual(malos, ["vivo", "sin fragmento"])
        self.assertEqual(base.leer_json(registro), {})

    def test_mae_org(self):
        self.probar(base, lambda d, *a, **k: ([], []))

    def test_demonio(self):
        import mutar_demonio
        self.probar(mutar_demonio, lambda d, *a, **k: ([], []))


class EnParalelo(unittest.TestCase):
    """Varios mutantes a la vez: de verdad a la vez, cada uno con sus puertos, el resultado en el orden
    pedido y el registro al día."""

    def test_trabajos(self):
        M = {"a": ("f", "x", "y")}
        self.assertEqual(base.leer_argumentos(["--trabajos", "1"], M)[3], 1)
        self.assertEqual(base.leer_argumentos(["--trabajos", "100000"], M)[3], os.cpu_count())
        for malo in (["--trabajos"], ["--trabajos", "0"], ["--trabajos", "dos"]):
            with self.assertRaises(base.Uso, msg=str(malo)):
                base.leer_argumentos(malo, M)

    def test_nunca_el_mismo_puerto_dos_veces(self):
        # El sistema puede dar el mismo puerto libre dos veces (lo suelta al cerrar): aquí lo da
        # seguro, y puerto_libre tiene que saltárselo.
        dados = iter([5001, 5001, 5002, 5001, 5003])

        class Falso:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def bind(self, _):
                self.p = next(dados)

            def getsockname(self):
                return ("127.0.0.1", self.p)

        antes = base.socket.socket
        base.socket.socket = lambda *a, **k: Falso()
        base._PUERTOS.clear()
        try:
            puertos = [base.puerto_libre() for _ in range(3)]
        finally:
            base.socket.socket = antes
            base._PUERTOS.clear()
        self.assertEqual(puertos, [5001, 5002, 5003])

    def test_a_la_vez_en_orden_y_con_registro(self):
        import time
        dir_ = tempfile.mkdtemp(prefix="paralelo-")
        self.addCleanup(subprocess.run, ["rm", "-rf", dir_], check=True)
        registro = os.path.join(dir_, "m.json")
        M = {f"m{i}": ("f.txt", "uno", "dos") for i in range(8)}
        M["sin"] = ("f.txt", "nada", "x")

        def copia():
            d = tempfile.mkdtemp(prefix="copia-", dir=dir_)
            with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
                fh.write("uno\n")
            return d

        def correr(d, nombre, fichero, asesinos):
            time.sleep(0.4)
            with open(os.path.join(d, fichero), encoding="utf-8") as fh:
                self.assertEqual(fh.read(), "dos\n")  # cada copia, con su mutante
            if nombre in ("m1", "m5"):
                return [], []  # VIVO
            with open(os.path.join(d, "vitest-x.json"), "w", encoding="utf-8") as fh:
                json.dump({"testResults": [{"name": os.path.join(d, "pruebas/unidad/x.test.ts"),
                                            "assertionResults": [{"status": "failed"}]}]}, fh)
            return ["unidad (x)"], []

        orden = ["m7", "sin", "m1", "m0", "m2", "m3", "m4", "m5", "m6"]
        inicio = time.monotonic()
        malos = base.ejecutar_mutantes(orden, M, registro, copia, correr, 8)
        self.assertLess(time.monotonic() - inicio, 1.5, "no corrieron a la vez")
        self.assertEqual(malos, ["sin", "m1", "m5"])
        datos = base.leer_json(registro)
        self.assertEqual(sorted(datos), ["m0", "m2", "m3", "m4", "m6", "m7"])
        self.assertEqual(datos["m0"], ["pruebas/unidad/x.test.ts"])
        self.assertEqual(os.listdir(dir_), ["m.json"], "quedan copias")

    def test_primero_el_que_lo_mato_y_solo_unitarias_que_existen(self):
        d = tempfile.mkdtemp(prefix="copia-")
        self.addCleanup(subprocess.run, ["rm", "-rf", d], check=True)
        os.makedirs(os.path.join(d, "pruebas", "unidad"))
        os.makedirs(os.path.join(d, "pruebas", "entorno"))
        open(os.path.join(d, "pruebas", "unidad", "a.test.ts"), "w").close()
        # Existe, pero es del entorno (necesita el demonio): no va primero.
        open(os.path.join(d, "pruebas", "entorno", "e.test.ts"), "w").close()
        llamadas = []

        def ejecutar(args, cwd, env, plazo, registro=None):
            llamadas.append(args)
            with open(args[-1].split("=", 1)[1], "w", encoding="utf-8") as fh:
                json.dump({"numFailedTests": 1, "testResults": [
                    {"name": os.path.join(d, "pruebas/unidad/a.test.ts"),
                     "assertionResults": [{"status": "failed", "title": "t"}]}]}, fh)
            return True

        antes = base.ejecutar
        base.ejecutar = ejecutar
        try:
            caidas = base.asesinos_primero(d, ["pruebas/unidad/a.test.ts",
                                               "pruebas/unidad/no-esta.test.ts",
                                               "pruebas/entorno/e.test.ts",
                                               "navegador:x.spec.ts"], {})
            nada = base.asesinos_primero(d, ["pruebas/entorno/e.test.ts"], {})
        finally:
            base.ejecutar = antes
        self.assertEqual(len(llamadas), 1)
        self.assertIn("pruebas/unidad/a.test.ts", llamadas[0])
        self.assertNotIn("pruebas/unidad/no-esta.test.ts", llamadas[0])
        self.assertNotIn("pruebas/entorno/e.test.ts", llamadas[0])
        self.assertTrue(caidas and caidas[0].startswith("unidad ("))
        self.assertEqual(nada, [])


class CambiadosDesde(unittest.TestCase):
    """Con git de verdad: lo de los commits, lo que no está en un commit, lo nuevo, y un renombrado
    con su nombre viejo y el nuevo."""

    def test_un_renombrado_sale_con_los_dos_nombres(self):
        raiz = tempfile.mkdtemp(prefix="raiz-")
        self.addCleanup(subprocess.run, ["rm", "-rf", raiz], check=True)
        g = lambda *a: subprocess.run(["git", "-C", raiz, *a], check=True, capture_output=True)
        g("init", "-q")
        g("config", "user.email", "x@y.z")
        g("config", "user.name", "x")
        os.makedirs(os.path.join(raiz, "p"))
        for rel in ("p/a.test.ts", "p/quieto.ts", "p/tocado.ts"):
            with open(os.path.join(raiz, rel), "w", encoding="utf-8") as fh:
                fh.write("".join(f"línea {i} de {rel}\n" for i in range(20)))
        g("add", "-A")
        g("commit", "-q", "-m", "base")
        g("branch", "base")
        g("mv", "p/a.test.ts", "p/b.test.ts")
        with open(os.path.join(raiz, "p/b.test.ts"), "a", encoding="utf-8") as fh:
            fh.write("una más\n")
        g("commit", "-q", "-am", "renombrar")
        with open(os.path.join(raiz, "p/tocado.ts"), "a", encoding="utf-8") as fh:
            fh.write("sin commit\n")
        with open(os.path.join(raiz, "p/nuevo.ts"), "w", encoding="utf-8") as fh:
            fh.write("nuevo\n")
        antes = base.RAIZ
        base.RAIZ = raiz
        try:
            cambios = base.cambiados_desde("base")
        finally:
            base.RAIZ = antes
        self.assertEqual(cambios, {"p/a.test.ts", "p/b.test.ts", "p/tocado.ts", "p/nuevo.ts"})


if __name__ == "__main__":
    unittest.main()
