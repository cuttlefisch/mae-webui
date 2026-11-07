#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Comprueba que los enlaces de los documentos org de este repositorio llevan a algún sitio.

En org, un enlace roto no avisa: se pinta como texto y solo falla cuando alguien lo sigue, quizá
meses después. Los documentos de este repositorio se enlazan entre sí (ADR, arquitectura, contribuir),
y los enlaces se mueven con cada renombrado. Esta comprobación corre con las demás pruebas.

Qué comprueba, en cada fichero .org del repositorio:

1. =file:= (y las rutas sin esquema, =./x.org=, =../x.org=): la ruta se resuelve desde el
   directorio del fichero que enlaza y tiene que existir *dentro del repositorio*, entre los
   ficheros que el repositorio lleva. Falla aunque el destino exista en esta máquina si:
   - sale del repositorio (=../../fuera=, una ruta absoluta, =~/...=, o un enlace simbólico que
     apunta fuera): en la integración continua no existe, y al publicar delataría el entorno;
   - git lo ignora: existe aquí y no en la integración continua.
2. =file:x.org::*Encabezado= y =file:x.org::#id=: el encabezado o el =CUSTOM_ID= existe en el
   destino (=file:::*X= es el mismo fichero). Cualquier otra opción de búsqueda falla: no se puede
   comprobar.
3. =[[*Encabezado]]= y =[[#id]]= dentro del mismo fichero.
4. =id:=: el identificador está definido con =:ID:= en algún fichero del repositorio.
5. =http:=, =https:= y =mailto:= no se comprueban (no hay red en la integración continua), pero
   cualquier otro tipo de enlace falla: lo que no se sabe comprobar no pasa en silencio.
6. Unos corchetes =[[= que no forman un enlace, un bloque sin cerrar o un fichero que no es UTF-8
   también fallan: si no, lo que viene detrás se dejaría de comprobar sin que nadie lo notara.

Se comprueban los enlaces entre corchetes, los enlaces entre ángulos (=<file:x>=) y los enlaces
sueltos =file:= e =id:=, que org también convierte en enlaces.

No son enlaces, y no se comprueban: el verbatim y el código en línea (=~...~=, ==...==), las líneas
de anchura fija (=: =), los comentarios (=# =) y los bloques =src=, =example=, =export= y
=comment=. Los demás bloques (=quote=, =center=, =verse=...) se exportan con sus enlaces, así que
se comprueban.

Qué ficheros cuentan: =git ls-files --cached --others --exclude-standard= que existan en disco, es
decir, lo rastreado más lo nuevo que no está ignorado. Así el resultado es el mismo antes de
confirmar, en local y en la integración continua.

Uso, desde cualquier sitio:
    python3 scripts/comprobar-enlaces.py [--raiz DIRECTORIO]

Sale con 0 si todo resuelve y con 1 si algo falla.
"""

import argparse
import os
import re
import subprocess
import sys

# Un enlace org: [[destino]] o [[destino][descripción]]. En el destino, \] y \[ y \\ son escapes.
# La descripción llega hasta el primer "]]" (puede llevar corchetes sueltos y partirse en líneas),
# pero no cruza otro "[[": así un enlace sin cerrar no se traga el siguiente.
ENLACE = re.compile(r"\[\[((?:\\.|[^\]\\\n])+)\](?:\[((?:(?!\[\[).)*?)\])?\]", re.S)
ESCAPE = re.compile(r"\\([\[\]\\])")
# Enlaces entre ángulos y sueltos, solo de los tipos que nos importan.
ENLACE_ANGULOS = re.compile(r"<((?:file|id):[^<>\n]+)>")
ENLACE_SUELTO = re.compile(r"(?<![\w:/<\[])((?:file|id):[^\s<>\[\]()]+)")

# Verbatim y código en línea, con los delimitadores de énfasis de org
# (org-emphasis-regexp-components): antes, inicio de línea, espacio o -('"{; después, fin de
# línea, espacio o -.,:!?;'")}\[ ; y sin espacio justo dentro de los marcadores.
EN_LINEA = re.compile(
    r"(?:(?<=^)|(?<=[\s\-('\"{]))([=~])(?=\S)(.+?)(?<=\S)\1(?=$|[\s\-.,:!?;'\")}\\\[])")

BLOQUE_INICIO = re.compile(r"^\s*#\+begin_(\w+)", re.I)
BLOQUE_FIN = re.compile(r"^\s*#\+end_(\w+)", re.I)
# Bloques cuyo contenido no es texto org: sus "enlaces" son ejemplos.
BLOQUES_LITERALES = {"src", "example", "export", "comment"}
# Anchura fija (": texto" o ":" solo) y comentarios ("# texto" o "#" solo).
LINEA_LITERAL = re.compile(r"^\s*(?::(?:\s|$)|#(?:\s|$))")

DEFINICION_ID = re.compile(r"^\s*:ID:\s+(\S+)\s*$", re.M)
CUSTOM_ID = re.compile(r"^\s*:CUSTOM_ID:\s+(\S+)\s*$", re.M)
ENCABEZADO = re.compile(r"^\*+\s+(.*?)\s*$", re.M)
PALABRAS_TODO = re.compile(r"^\s*#\+(?:SEQ_|TYP_)?TODO:(.*)$", re.M | re.I)
PRIORIDAD = re.compile(r"^\[#[A-Za-z0-9]\]\s*")
ETIQUETAS_FINAL = re.compile(r"\s+:[\w@#%:]+:$")
CONTADOR_FINAL = re.compile(r"\s*\[\d*(?:/\d*|%)\]$")

SIN_COMPROBAR = ("http:", "https:", "mailto:")


class NoLegible(Exception):
    pass


def ficheros_del_repositorio(raiz):
    """Rutas relativas (con /) de lo rastreado y lo nuevo no ignorado que existe en disco."""
    salida = subprocess.run(
        ["git", "-C", raiz, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        check=True,
        capture_output=True,
    ).stdout
    rutas = {r.decode("utf-8") for r in salida.split(b"\0") if r}
    # Un fichero borrado o renombrado sin "git add" sigue en el índice: no existe, no cuenta.
    return {r for r in rutas if os.path.lexists(os.path.join(raiz, r))}


def leer(ruta):
    try:
        with open(ruta, encoding="utf-8") as fh:
            return fh.read().lstrip("\ufeff")
    except UnicodeDecodeError as e:
        raise NoLegible(f"no es UTF-8 ({e.reason} en el byte {e.start})") from None


def blanquear(texto, inicio, fin):
    """Cambia texto[inicio:fin] por espacios, conservando los saltos de línea."""
    trozo = re.sub(r"[^\n]", " ", texto[inicio:fin])
    return texto[:inicio] + trozo + texto[fin:]


def sin_verbatim(linea):
    def quitar(segmento):
        return EN_LINEA.sub(lambda m: " " * len(m.group(0)), segmento)

    if linea.lstrip().startswith("|"):
        # En una tabla, el verbatim no cruza celdas.
        return "|".join(quitar(celda) for celda in linea.split("|"))
    return quitar(linea)


def preparar(texto):
    """El texto con lo que no son enlaces en blanco, y los fallos de estructura.

    Se conservan los saltos de línea para que los números de línea sigan valiendo.
    """
    lineas, fallos = [], []
    abierto = None  # (nombre, línea) del bloque literal abierto
    for n, linea in enumerate(texto.split("\n"), 1):
        if abierto:
            fin = BLOQUE_FIN.match(linea)
            if fin and fin.group(1).lower() == abierto[0]:
                abierto = None
            lineas.append("")
            continue
        inicio = BLOQUE_INICIO.match(linea)
        if inicio:
            if inicio.group(1).lower() in BLOQUES_LITERALES:
                abierto = (inicio.group(1).lower(), n)
            lineas.append("")
            continue
        if BLOQUE_FIN.match(linea) or LINEA_LITERAL.match(linea):
            lineas.append("")
            continue
        lineas.append(sin_verbatim(linea))
    if abierto:
        fallos.append((abierto[1], f"bloque #+begin_{abierto[0]} sin su #+end_{abierto[0]}: "
                                   "lo que sigue no se comprobaría"))
    return "\n".join(lineas), fallos


def palabras_todo(texto):
    palabras = {"TODO", "DONE", "COMMENT"}
    for m in PALABRAS_TODO.finditer(texto):
        for p in m.group(1).split():
            if p != "|":
                palabras.add(re.sub(r"\(.*\)$", "", p))
    return palabras


def texto_de_encabezado(crudo, palabras):
    crudo = ETIQUETAS_FINAL.sub("", crudo.strip())
    crudo = CONTADOR_FINAL.sub("", crudo)
    partes = crudo.split(None, 1)
    while partes and partes[0] in palabras:
        crudo = partes[1] if len(partes) > 1 else ""
        partes = crudo.split(None, 1)
    return PRIORIDAD.sub("", crudo).strip()


def encabezados(texto):
    palabras = palabras_todo(texto)
    return {texto_de_encabezado(m.group(1), palabras) for m in ENCABEZADO.finditer(texto)}


def comprobar_ancla(ancla, texto_destino, donde):
    """Falla si el ancla (*Encabezado o #id) no está en el texto destino."""
    if ancla.startswith("*"):
        buscado = texto_de_encabezado(ancla[1:], palabras_todo(texto_destino))
        if buscado not in encabezados(texto_destino):
            return f"no hay ningún encabezado «{ancla[1:]}» en {donde}"
        return None
    if ancla.startswith("#"):
        if ancla[1:] not in set(CUSTOM_ID.findall(texto_destino)):
            return f"no hay ningún CUSTOM_ID «{ancla[1:]}» en {donde}"
        return None
    return f"la opción de búsqueda «::{ancla}» no se puede comprobar; usa ::*Encabezado o ::#id"


class Repositorio:
    def __init__(self, raiz):
        self.raiz = os.path.abspath(raiz)
        self.raiz_real = os.path.realpath(self.raiz)
        self.ficheros = ficheros_del_repositorio(self.raiz)
        self.directorios = set()
        for f in self.ficheros:
            partes = f.split("/")[:-1]
            for i in range(1, len(partes) + 1):
                self.directorios.add("/".join(partes[:i]))

    def dentro(self, rel):
        """El destino real (enlaces simbólicos resueltos) está dentro del repositorio."""
        real = os.path.realpath(os.path.join(self.raiz, rel))
        return real == self.raiz_real or real.startswith(self.raiz_real + os.sep)

    def resolver(self, rel_origen, ruta):
        """Devuelve (ruta relativa normalizada, None) o (None, motivo del fallo)."""
        if ruta.startswith("~") or os.path.isabs(ruta):
            return None, "ruta absoluta o del directorio personal: no existe en la integración continua"
        destino = os.path.normpath(os.path.join(os.path.dirname(rel_origen), ruta))
        destino = destino.replace(os.sep, "/")
        if destino == ".":
            destino = ""
        if destino == ".." or destino.startswith("../"):
            return None, "sale del repositorio"
        es_fichero = destino in self.ficheros
        es_directorio = destino == "" or destino in self.directorios
        if not (es_fichero or es_directorio):
            if os.path.lexists(os.path.join(self.raiz, destino)):
                return None, "existe aquí, pero git lo ignora: en la integración continua no existe"
            return None, "no existe"
        if not self.dentro(destino):
            return None, "es un enlace simbólico que sale del repositorio"
        if not os.path.exists(os.path.join(self.raiz, destino)):
            return None, "es un enlace simbólico roto"
        if ruta.endswith("/") and not es_directorio:
            return None, "acaba en / pero es un fichero, no un directorio"
        return destino, None


def comprobar(raiz):
    repo = Repositorio(raiz)
    orgs = sorted(f for f in repo.ficheros if f.endswith(".org")
                  and os.path.isfile(os.path.join(repo.raiz, f)))

    fallos = []
    textos, limpios = {}, {}
    for rel in orgs:
        try:
            textos[rel] = leer(os.path.join(repo.raiz, rel))
        except NoLegible as e:
            fallos.append(f"{rel}: {e}")
            continue
        limpios[rel], estructura = preparar(textos[rel])
        fallos.extend(f"{rel}:{n}: {motivo}" for n, motivo in estructura)

    ids = set()
    for limpio in limpios.values():
        ids.update(DEFINICION_ID.findall(limpio))

    total = 0
    for rel, limpio in limpios.items():
        encontrados = []
        for m in ENLACE.finditer(limpio):
            encontrados.append((m.start(), ESCAPE.sub(r"\1", m.group(1)).strip()))
            limpio = blanquear(limpio, m.start(), m.end())
        for m in ENLACE_ANGULOS.finditer(limpio):
            encontrados.append((m.start(), m.group(1).strip()))
            limpio = blanquear(limpio, m.start(), m.end())
        for m in ENLACE_SUELTO.finditer(limpio):
            # Como org, la puntuación final no es parte del enlace suelto.
            encontrados.append((m.start(), m.group(1).rstrip(".,;:!?'\"")))
        for m in re.finditer(r"\[\[", limpio):
            linea = limpio.count("\n", 0, m.start()) + 1
            fallos.append(f"{rel}:{linea}: «[[» que no forma un enlace: lo que sigue no se comprobaría")
        for inicio, destino in sorted(encontrados):
            total += 1
            linea = limpios[rel].count("\n", 0, inicio) + 1
            motivo = comprobar_destino(repo, rel, textos[rel], destino, ids)
            if motivo:
                fallos.append(f"{rel}:{linea}: [[{destino}]]: {motivo}")
    return orgs, total, fallos


def comprobar_destino(repo, rel, texto, destino, ids):
    if destino.startswith(SIN_COMPROBAR):
        return None
    if destino.startswith("id:"):
        if destino[3:] not in ids:
            return "ningún fichero del repositorio define ese :ID:"
        return None
    if destino.startswith(("*", "#")):
        return comprobar_ancla(destino, texto, "este fichero")

    if destino.startswith("file:"):
        ruta = destino[len("file:"):]
    elif destino.startswith(("./", "../", "/", "~")):
        ruta = destino
    else:
        return "tipo de enlace no reconocido; usa file:, id:, *Encabezado, #id o una URL"

    ruta, _, ancla = ruta.partition("::")
    if not ruta:
        if not ancla:
            return "ruta vacía"
        return comprobar_ancla(ancla, texto, "este fichero")
    resuelto, motivo = repo.resolver(rel, ruta)
    if motivo:
        return motivo
    if ancla:
        if resuelto not in repo.ficheros or not resuelto.endswith(".org") \
                or not os.path.isfile(os.path.join(repo.raiz, resuelto)):
            return f"«::{ancla}» solo se comprueba en ficheros .org"
        try:
            texto_destino = leer(os.path.join(repo.raiz, resuelto))
        except NoLegible as e:
            return f"{resuelto} {e}"
        return comprobar_ancla(ancla, texto_destino, resuelto)
    return None


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    p.add_argument(
        "--raiz",
        default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        help="raíz del repositorio (por omisión, la de este script)",
    )
    args = p.parse_args(argv)
    orgs, total, fallos = comprobar(args.raiz)
    print(f"  ficheros org: {len(orgs)}")
    print(f"  enlaces:      {total}")
    for f in fallos:
        print(f"  FALLO: {f}")
    if fallos:
        print(f"\n{len(fallos)} fallo(s).")
        return 1
    if not orgs:
        # Un repositorio sin documentos org es un error de invocación (raíz equivocada), no un
        # éxito: así un --raiz mal puesto no pasa en verde sin haber mirado nada.
        print("\nNo hay ningún fichero org: ¿raíz equivocada?")
        return 1
    print("\nTodos los enlaces resuelven.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
