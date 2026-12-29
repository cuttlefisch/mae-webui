#!/usr/bin/env python3
"""Comprueba que el índice de los ADR (adrs/README.org) dice lo mismo que cada ADR.

Cada ADR lleva, bajo el título, una línea `#+ESTADO_ADR: <estado>` con un estado de ESTADOS. Falla si:
- un ADR no lleva la línea, o su estado no es de la lista;
- el estado no aparece en el texto de su sección «* Estado» (la línea y la prosa no pueden contradecirse);
- la fila del índice no empieza por ese mismo estado;
- un ADR no tiene fila, o una fila enlaza a un fichero que no existe;
- falta un número entre 0001 y el último y no está explicado en «* Números sin ADR» del índice
  (o lo está y el fichero existe).
Sólo lee ficheros: para un mismo árbol, el resultado es siempre el mismo.
"""
import re
import sys
from pathlib import Path

# Los estados que ya se usaban el 22/12: «Aceptada» (en conversación) y «Decidida» (por el equipo de
# desarrollo) se han usado los dos para lo mismo; se dejan los dos para no reescribir lo que cada ADR dice.
ESTADOS = ("Propuesta", "Aceptada en parte", "Aceptada", "Decidida", "Sustituida", "Retirada")

LINEA = re.compile(r"^#\+ESTADO_ADR:[ \t]*(.+?)[ \t]*$", re.MULTILINE)
SECCION_ESTADO = re.compile(r"^\* Estado[ \t]*\n(.*?)(?=^\* |\Z)", re.MULTILINE | re.DOTALL)
FILA = re.compile(r"^\| \[\[file:((\d{4})-[^\]]+\.org)\]\[(\d{4})\]\] \|[^|]*\| ([^|]*?) \|$", re.MULTILINE)
SIN_ADR = re.compile(r"^\* Números sin ADR[ \t]*\n(.*?)(?=^\* |\Z)", re.MULTILINE | re.DOTALL)
NUMERO_SIN_ADR = re.compile(r"^- \*(\d{4})\*", re.MULTILINE)
FICHERO = re.compile(r"^(\d{4})-.+\.org$")


def estado_de(nombre, texto):
    """(estado, None) o (None, error) para el texto de un ADR."""
    m = LINEA.search(texto)
    if not m:
        return None, f"{nombre}: falta la línea '#+ESTADO_ADR: <estado>' ({', '.join(ESTADOS)})"
    estado = m.group(1)
    if estado not in ESTADOS:
        return None, f"{nombre}: estado desconocido {estado!r}; uno de: {', '.join(ESTADOS)}"
    s = SECCION_ESTADO.search(texto)
    if not s:
        return None, f"{nombre}: falta la sección '* Estado'"
    if estado.lower() not in s.group(1).lower():
        return None, f"{nombre}: la línea dice {estado!r}, pero su sección «Estado» no lo dice"
    return estado, None


def comprobar(indice, adrs):
    """Errores (lista vacía si todo cuadra). `indice`: el texto del README; `adrs`: {fichero: texto}."""
    errores = []
    filas = {}
    for m in FILA.finditer(indice):
        fichero, num, texto_num, estado_fila = m.groups()
        if num != texto_num:
            errores.append(f"README.org: la fila {texto_num} enlaza a {fichero}")
        if fichero in filas:
            errores.append(f"README.org: {fichero} tiene dos filas")
        filas[fichero] = estado_fila.strip()

    for fichero in sorted(filas):
        if fichero not in adrs:
            errores.append(f"README.org: la fila enlaza a {fichero}, que no existe")

    numeros = set()
    for fichero in sorted(adrs):
        numeros.add(FICHERO.match(fichero).group(1))
        estado, error = estado_de(fichero, adrs[fichero])
        if error:
            errores.append(error)
        if fichero not in filas:
            errores.append(f"README.org: {fichero} no tiene fila")
        elif estado:
            fila = filas[fichero]
            # «Aceptada» no vale por «Aceptada en parte»: el estado de la fila es el más largo que encaja.
            de_fila = max(
                (e for e in ESTADOS if fila.startswith(e) and not fila[len(e) : len(e) + 1].isalpha()),
                key=len,
                default=None,
            )
            if de_fila != estado:
                errores.append(f"README.org: la fila de {fichero} dice {fila!r}; el ADR dice {estado!r}")

    m = SIN_ADR.search(indice)
    explicados = set(NUMERO_SIN_ADR.findall(m.group(1))) if m else set()
    if numeros:
        for n in range(1, max(int(x) for x in numeros) + 1):
            num = f"{n:04d}"
            if num not in numeros and num not in explicados:
                errores.append(f"README.org: falta el ADR {num} y no está en «Números sin ADR»")
    for num in sorted(explicados & numeros):
        errores.append(f"README.org: {num} está en «Números sin ADR», pero el ADR existe")
    return errores


def main():
    raiz = Path(__file__).resolve().parent.parent / "adrs"
    indice = (raiz / "README.org").read_text(encoding="utf8")
    adrs = {p.name: p.read_text(encoding="utf8") for p in sorted(raiz.glob("*.org")) if FICHERO.match(p.name)}
    errores = comprobar(indice, adrs)
    if errores:
        print("\n".join(errores), file=sys.stderr)
        return 1
    print(f"OK: los {len(adrs)} ADR y su índice dicen el mismo estado")
    return 0


if __name__ == "__main__":
    sys.exit(main())
