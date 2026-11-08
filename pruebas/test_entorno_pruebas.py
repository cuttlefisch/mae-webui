# SPDX-License-Identifier: GPL-3.0-or-later
"""Pruebas de `scripts/entorno.sh pruebas`, el demonio de usar y tirar de las pruebas.

Las pruebas del entorno corren dentro de él, así que no verían si deja de limpiar, si elige un
puerto que Docker sin privilegios no reenvía o si no quita lo que dejó una ejecución matada: esto
lo mira desde fuera. Cada prueba está pensada para caer si se quita el mecanismo que nombra; se
comprueba rompiéndolo.

Necesitan Docker y la imagen del demonio (scripts/entorno.sh construir): solo con
MAE_WEB_ENTORNO=1 (en la integración continua, que no tiene Docker, se saltan).
    MAE_WEB_ENTORNO=1 python3 -m unittest pruebas/test_entorno_pruebas.py -v
"""

import hashlib
import os
import signal
import subprocess
import time
import unittest

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(RAIZ, "scripts", "entorno.sh")
PROYECTO = "mae-web-" + hashlib.sha256(RAIZ.encode()).hexdigest()[:8] + "-pruebas-"
DIRS = os.path.join(RAIZ, ".cache", "pruebas-demonio")


def restos():
    """Contenedores, volúmenes y redes de demonios de pruebas de esta copia, y sus directorios."""
    def nombres(orden, formato):
        r = subprocess.run(["docker", *orden, "--format", formato], capture_output=True, text=True,
                           check=True)
        return [n for n in r.stdout.split() if n.startswith(PROYECTO)]
    dirs = sorted(os.listdir(DIRS)) if os.path.isdir(DIRS) else []
    return {"contenedores": nombres(["ps", "-a"], "{{.Names}}"),
            "volumenes": nombres(["volume", "ls"], "{{.Name}}"),
            "redes": nombres(["network", "ls"], "{{.Name}}"), "dirs": dirs}


VACIO = {"contenedores": [], "volumenes": [], "redes": [], "dirs": []}


def pruebas(*orden, **kw):
    return subprocess.run([SCRIPT, "pruebas", *orden], capture_output=True, text=True, timeout=180,
                          **kw)


@unittest.skipUnless(os.environ.get("MAE_WEB_ENTORNO") == "1", "necesita Docker y la imagen")
class EntornoPruebas(unittest.TestCase):
    def setUp(self):
        self.assertEqual(restos(), VACIO, "quedan restos de antes: no se puede saber qué deja esta")

    def test_el_codigo_de_salida_es_el_de_la_orden_y_no_queda_nada(self):
        r = pruebas("sh", "-c", "exit 7")
        self.assertEqual(r.returncode, 7, r.stderr[-2000:])
        self.assertEqual(restos(), VACIO)

    def test_el_demonio_acepta_en_su_puerto_fuera_del_rango_efimero_y_esta_sembrado(self):
        # El puerto que reciben las pruebas tiene que aceptar conexiones (con Docker sin privilegios,
        # uno del rango efímero sale en `docker port` pero no se reenvía) y la KB demo, estar.
        r = pruebas("node", "-e", """
            const net = require("node:net");
            const p = Number(process.env.MAE_WEB_PUERTO_DEMONIO);
            const s = net.connect(p, "127.0.0.1", () => { console.log("PUERTO " + p); s.end(); });
            s.on("error", (e) => { console.error(e.code); process.exit(3); });
        """)
        self.assertEqual(r.returncode, 0, r.stderr[-2000:])
        self.assertIn("KB demo sembrada: 12 nodos", r.stdout)
        puerto = int(r.stdout.split("PUERTO ")[1].split()[0])
        self.assertTrue(9500 <= puerto <= 9999, puerto)
        self.assertEqual(restos(), VACIO)

    def test_lo_que_deja_una_ejecucion_matada_lo_quita_la_siguiente(self):
        p = subprocess.Popen([SCRIPT, "pruebas", "sleep", "300"], stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            fin = time.monotonic() + 120
            while not restos()["contenedores"]:
                self.assertLess(time.monotonic(), fin, "el demonio de las pruebas no arrancó")
                time.sleep(0.5)
            time.sleep(1)
        finally:
            # SIGKILL: el envoltorio no puede limpiar.
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
        self.assertNotEqual(restos()["contenedores"], [])
        r = pruebas("true")
        self.assertEqual(r.returncode, 0, r.stderr[-2000:])
        self.assertEqual(restos(), VACIO)


if __name__ == "__main__":
    unittest.main()
