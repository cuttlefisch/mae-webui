# SPDX-License-Identifier: GPL-3.0-or-later
"""El lector del registro de la revisión (scripts/registro-revision.py), con la exportación de verdad.

Los datos (pruebas/datos/registro-revision/) son los de un ensayo de punta a punta contra el demonio de verdad
(oidc-revision-practica.spec.ts con MAE_WEB_EXPORTAR_REVISION):
`kb review export`, `binding list`, los nombres del proveedor de pruebas (scripts/nombres-idp.py) y las
solicitudes de cada página. Dos cambios: el usuario del sistema del operador («os_user») se
cambió por «operador», volviendo a codificar esos eventos y rehaciendo la cadena (las huellas de las personas, ficticias; con esos
campos, y el lector no las comprueba); y la clave pública del demonio de la cabecera («daemon_key», una
de cada arranque de pruebas) por un texto que lo dice, para que gitleaks no la tome por un secreto (su
regla genérica lo hacía). El lector solo la copia a la tabla. También los motivos de las solicitudes y de la política se
reescribieron, codificando otra vez esos eventos. Solo biblioteca estándar.

Los casos del ensayo: (a) el de siempre, tres personas; (b) la autora revisa la suya con un
motivo; (d) dora, en las dos listas, revisa la suya con un motivo y no puede aprobarla; (e) dora
aprueba y pone en vigor la suya, con un motivo cada vez, tras revisarla eva.
"""
import base64
import hashlib
import importlib.util
import json
import os
import re
import tempfile
import unittest

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATOS = os.path.join(RAIZ, "pruebas", "datos", "registro-revision")
A = "procedimiento-ordinario"
B = "procedimiento-de-practica"
D = "procedimiento-de-dora-uno"
E = "procedimiento-de-dora-dos"

_spec = importlib.util.spec_from_file_location(
    "registro_revision", os.path.join(RAIZ, "scripts", "registro-revision.py"))
lector = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(lector)


def leer(nombre):
    with open(os.path.join(DATOS, nombre), "rb") as f:
        return f.read()


EXPORTACION = leer("export.jsonl")
VINCULACIONES = leer("vinculaciones.tsv")
SOLICITUDES = dict(l.split("\t") for l in leer("solicitudes.tsv").decode().splitlines() if l)


def eventos_crudos(exportacion=EXPORTACION):
    """Los eventos del fichero, contados aquí, sin el lector: [(seq, contenido)]."""
    out = []
    for linea in exportacion.decode().splitlines():
        j = json.loads(linea)
        if j.get("type") == "event":
            out.append((None, json.loads(base64.b64decode(j["canonical"]))))
    return [(c["seq"], c) for _, c in out]


def cuentas_crudas():
    """{huella: sujeto} de la tabla, leída aquí."""
    filas = VINCULACIONES.decode().splitlines()[1:]
    return {f.split("\t")[2]: f.split("\t")[1] for f in filas if f.strip()}


def filas(texto):
    """Las filas de la tabla org: [[seq, hora, qué, quién, excepción, detalle]]."""
    ls = [l for l in texto.splitlines() if l.startswith("| ") and not l.startswith("| seq ")]
    return [[c.strip() for c in l.strip("|").split("|")] for l in ls]


def personas(texto):
    m = re.search(r"Personas distintas que actuaron sobre el documento \(de la cadena, por su huella; sin "
                  r"contar al operador que atestigua la autoría\): (\d+)", texto)
    return int(m.group(1)) if m else None


def tabla(nodo, exportacion=EXPORTACION, vinculaciones=VINCULACIONES, nombres=None):
    return lector.tabla(exportacion, vinculaciones, nodo, nombres)


def con_evento(exportacion, seq, cambiar):
    """La exportación con el contenido del evento `seq` cambiado por `cambiar(contenido)`."""
    out = []
    for linea in exportacion.decode().splitlines():
        j = json.loads(linea)
        if j.get("type") == "event":
            c = json.loads(base64.b64decode(j["canonical"]))
            if c["seq"] == seq:
                cambiar(c)
                j["canonical"] = base64.b64encode(json.dumps(c).encode()).decode()
        out.append(json.dumps(j))
    return ("\n".join(out) + "\n").encode()


class LosCasosDeLaPractica(unittest.TestCase):
    def test_ningun_evento_se_pierde(self):
        # Para cada documento: sus filas más las de los otros son los eventos del fichero, contados
        # aquí, y cada seq sale una vez, en un sitio o en el otro.
        crudos = sorted(s for s, _ in eventos_crudos())
        for nodo in (A, B, D, E):
            texto = tabla(nodo)
            otros = [int(x) for x in re.findall(r"^- seq (\d+):", texto, re.M)]
            suyos = [int(f[0]) for f in filas(texto)]
            self.assertEqual(sorted(suyos + otros), crudos, nodo)
            self.assertIn(f"- Eventos leídos: {len(crudos)}; de este documento: {len(suyos)}; "
                          f"de otros: {len(otros)}", texto)

    def test_a_el_de_siempre_tres_personas_sin_excepcion(self):
        texto = tabla(A)
        f = filas(texto)
        self.assertEqual([x[2] for x in f], ["atestigua la autoría", "pide la revisión", "adjunta",
                                             "revisa", "aprueba", "pone en vigor"])
        self.assertEqual([x[4] for x in f], [""] * 6)
        self.assertIn("act=reviewed", f[3][5])
        pdf = [c for _, c in eventos_crudos() if c["kind"] == "attach"
               and SOLICITUDES[A].removeprefix("rq-") in c["payload"]["revision_id"]][0]
        self.assertIn(f"rendered_pdf_sha256={pdf['payload']['sha256']}", f[4][5])
        self.assertEqual(personas(texto), 3)

    def test_b_la_autora_revisa_la_suya_con_su_motivo(self):
        texto = tabla(B)
        f = filas(texto)
        revisa = [x for x in f if x[2] == "revisa"][0]
        self.assertEqual(revisa[4], "revisado por su autor, motivo: Soy la única que conoce este procedimiento.")
        self.assertEqual([x[4] for x in f if x[2] in ("aprueba", "pone en vigor")], ["", ""])
        self.assertEqual(personas(texto), 2)

    def test_d_una_persona_sola_no_llega_a_aprobar(self):
        texto = tabla(D)
        f = filas(texto)
        self.assertEqual([x[2] for x in f], ["atestigua la autoría", "pide la revisión", "adjunta", "revisa"])
        self.assertEqual(f[3][4], "revisado por su autor, motivo: La reviso yo: la escribí con el equipo.")
        self.assertEqual(personas(texto), 1)

    def test_e_aprobado_y_puesto_en_vigor_por_su_autor_cada_uno_con_su_motivo(self):
        texto = tabla(E)
        f = filas(texto)
        por_que = {x[2]: x[4] for x in f}
        self.assertEqual(por_que["revisa"], "")
        self.assertEqual(por_que["aprueba"], "aprobado por su autor, motivo: Soy la única que aprueba en esta área.")
        self.assertEqual(por_que["pone en vigor"],
                         "puesto en vigor por su autor, motivo: La pongo en vigor yo: no hay otra persona que apruebe.")
        # Dos personas: quien escribe, aprueba y pone en vigor, y quien revisó.
        self.assertEqual(personas(texto), 2)

    def test_e_con_los_nombres_del_proveedor_quien_es_quien(self):
        # Los nombres de verdad del proveedor de pruebas (con el script): dora pide, aprueba y pone en
        # vigor; eva revisa.
        f = filas(tabla(E, nombres=leer("nombres.tsv")))
        quien = {x[2]: x[3].split(" (sujeto ")[0] for x in f if x[2] != "atestigua la autoría"}
        self.assertEqual(quien, {"pide la revisión": "Dora (pruebas)", "adjunta": "Dora (pruebas)",
                                 "revisa": "Eva (pruebas)", "aprueba": "Dora (pruebas)",
                                 "pone en vigor": "Dora (pruebas)"})

    def test_cada_persona_por_su_huella_en_la_tabla_de_vinculaciones(self):
        cuentas = cuentas_crudas()
        por_seq = dict(eventos_crudos())
        for nodo in (A, B, D, E):
            for x in filas(tabla(nodo)):
                actor = por_seq[int(x[0])]["actor"]
                if actor.get("kind") != "person":
                    continue
                self.assertIn(f"(sujeto {cuentas[actor['principal']]}, de ", x[3], (nodo, x))
                self.assertIn(f"; huella {actor['principal']})", x[3], (nodo, x))
        # En (a), quien pide, quien revisa y quien aprueba son tres cuentas distintas.
        f = filas(tabla(A))
        self.assertEqual(len({f[1][3], f[3][3], f[4][3]}), 3)

    def test_la_cabecera_ata_la_tabla_al_fichero_sellado(self):
        texto = tabla(A)
        self.assertIn(f"sha256 {hashlib.sha256(EXPORTACION).hexdigest()}", texto)
        self.assertIn(f"Vinculaciones (mae-daemon binding list): sha256 {hashlib.sha256(VINCULACIONES).hexdigest()}",
                      texto)
        self.assertIn("- Nombres: ninguno", texto)
        self.assertIn("Una persona pasó `mae-daemon kb review verify` sobre la exportación antes de esto; "
                      "este lector no comprueba firmas ni la cadena.", texto)
        # Solo en castellano: ninguna frase en inglés en la cabecera.
        self.assertNotRegex(texto.split("| seq |")[0], r"\b(the|was|does|before)\b")
        ultimo = max(s for s, _ in eventos_crudos())
        self.assertRegex(texto, rf"Cabeza exportada: secuencia {ultimo}, firmada a las 2026-12-29T")


class LoQueNoSeAdivina(unittest.TestCase):
    def test_una_huella_sin_fila_sale_tal_cual(self):
        aprueba = [c for _, c in eventos_crudos() if c["kind"] == "approve"][0]["actor"]["principal"]
        sin = b"\n".join(l for l in VINCULACIONES.splitlines() if aprueba.encode() not in l) + b"\n"
        fila = [x for x in filas(tabla(A, vinculaciones=sin)) if x[2] == "aprueba"][0]
        self.assertEqual(fila[3], f"sin vincular ({aprueba})")

    def test_dos_cuentas_con_la_misma_huella_es_un_error(self):
        lineas = VINCULACIONES.decode().splitlines()
        c = lineas[1].split("\t")
        otra = "\t".join([c[0], "otro-sujeto"] + c[2:])
        with self.assertRaises(lector.DatosIlegibles):
            tabla(A, vinculaciones=("\n".join(lineas + [otra]) + "\n").encode())

    def test_un_tipo_que_no_conoce_sale_con_el_suyo(self):
        seq = [x for x in filas(tabla(A)) if x[2] == "revisa"][0][0]
        exp = con_evento(EXPORTACION, int(seq), lambda c: c.update(kind="baseline"))
        f = filas(tabla(A, exportacion=exp))
        self.assertEqual([x[2] for x in f if x[0] == seq], ["desconocido: 'baseline'"])
        self.assertEqual(len(f), 6)

    def test_otro_acto_sale_con_el_suyo(self):
        seq = [x for x in filas(tabla(A)) if x[2] == "revisa"][0][0]
        exp = con_evento(EXPORTACION, int(seq), lambda c: c["payload"].update(act="lowered"))
        f = filas(tabla(A, exportacion=exp))
        self.assertEqual([x[2] for x in f if x[0] == seq], ["acto: 'lowered'"])

    def test_con_los_nombres_la_persona_sale_por_su_nombre_y_su_huella_despues(self):
        sujetos = sorted(set(cuentas_crudas().values()))
        nombres = "".join(f"{s}\tPersona {i}\n" for i, s in enumerate(sujetos)).encode()
        texto = tabla(A, nombres=nombres)
        self.assertIn(f"- Nombres: sha256 {hashlib.sha256(nombres).hexdigest()}", texto)
        por_sujeto = {s: f"Persona {i}" for i, s in enumerate(sujetos)}
        cuentas = cuentas_crudas()
        por_seq = dict(eventos_crudos())
        for x in filas(texto):
            actor = por_seq[int(x[0])]["actor"]
            if actor.get("kind") == "person":
                self.assertTrue(x[3].startswith(por_sujeto[cuentas[actor["principal"]]] + " (sujeto "), x)
        # Dos nombres para un sujeto: error, no uno de los dos.
        with self.assertRaises(lector.DatosIlegibles):
            tabla(A, nombres=nombres + f"{sujetos[0]}\tOtra\n".encode())

    def test_los_nombres_dicen_de_donde_salen(self):
        sujetos = sorted(set(cuentas_crudas().values()))
        nombres = "".join(f"{s}\tPersona {i}\n" for i, s in enumerate(sujetos)).encode()
        self.assertIn("Los nombres salen de ese fichero (del proveedor de identidad, scripts/nombres-idp.py), "
                      "no de la cadena firmada", tabla(A, nombres=nombres))

    def test_un_fichero_de_nombres_que_no_nombra_a_nadie_del_documento_se_dice(self):
        ajenos = "".join(f"{c * 64}\tAlguien {c}\n" for c in "0123").encode()
        self.assertIn("ningún sujeto del documento está en el fichero de nombres: ¿otro sub_mode",
                      tabla(A, nombres=ajenos))
        sujetos = sorted(set(cuentas_crudas().values()))
        buenos = "".join(f"{s}\tPersona {i}\n" for i, s in enumerate(sujetos)).encode()
        self.assertNotIn("ningún sujeto del documento", tabla(A, nombres=buenos))
        self.assertNotIn("ningún sujeto del documento", tabla(A))

    def test_un_sujeto_dos_veces_es_un_error_aunque_sea_con_el_mismo_nombre(self):
        s0 = sorted(set(cuentas_crudas().values()))[0]
        with self.assertRaises(lector.DatosIlegibles):
            tabla(A, nombres=f"{s0}\tUsuario 1\n{s0}\tUsuario 1\n".encode())

    def test_dos_personas_con_el_mismo_nombre_se_marcan(self):
        sujetos = sorted(set(cuentas_crudas().values()))
        nombres = "".join(f"{s}\tLa misma\n" for s in sujetos[:2]).encode()
        nombres += "".join(f"{s}\tOtra {i}\n" for i, s in enumerate(sujetos[2:])).encode()
        marcadas = [x[3] for x in filas(tabla(A, nombres=nombres)) if x[3].startswith("La misma")]
        self.assertTrue(marcadas)
        for q in marcadas:
            self.assertIn("[¡mismo nombre que otra persona: mirar el sujeto!]", q)
        self.assertFalse([x[3] for x in filas(tabla(A, nombres=nombres))
                          if x[3].startswith("Otra") and "mismo nombre" in x[3]])

    def test_el_operador_sale_como_operador(self):
        self.assertEqual(filas(tabla(A))[0][3], "el operador (operador)")


class SoloLeeYEscribeUnFichero(unittest.TestCase):
    def test_no_abre_conexiones(self):
        with open(os.path.join(RAIZ, "scripts", "registro-revision.py"), encoding="utf-8") as f:
            fuente = f.read()
        for m in ("socket", "urllib", "http", "subprocess", "ssl"):
            self.assertNotRegex(fuente, rf"^\s*(import|from)\s+{m}\b", m)

    def test_escribe_su_salida_y_no_pisa_una_que_ya_esta(self):
        with tempfile.TemporaryDirectory() as d:
            salida = os.path.join(d, "registro.org")
            args = ["--exportacion", os.path.join(DATOS, "export.jsonl"),
                    "--vinculaciones", os.path.join(DATOS, "vinculaciones.tsv"),
                    "--nodo", E, "--salida", salida]
            self.assertEqual(lector.main(args), 0)
            with open(salida, encoding="utf-8") as f:
                self.assertIn(SOLICITUDES[E], f.read())
            self.assertEqual(sorted(os.listdir(d)), ["registro.org"])
            self.assertEqual(lector.main(args), 1)

    def test_datos_que_no_se_leen_no_escriben_nada(self):
        with tempfile.TemporaryDirectory() as d:
            mala = os.path.join(d, "mala.jsonl")
            with open(mala, "w", encoding="utf-8") as f:
                f.write('{"type":"header"}\n{"type":"event","canonical":"no-es-base64!"}\n{"type":"head"}\n')
            salida = os.path.join(d, "registro.org")
            self.assertEqual(lector.main(["--exportacion", mala, "--vinculaciones",
                                          os.path.join(DATOS, "vinculaciones.tsv"),
                                          "--nodo", A, "--salida", salida]), 1)
            self.assertFalse(os.path.exists(salida))


if __name__ == "__main__":
    unittest.main()
