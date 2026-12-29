#!/usr/bin/env python3
"""El registro de la revisión de un documento, en una tabla, leído de la exportación de MAE.

Mientras el papel de auditor de MAE (ADR-117 D9) no está en el demonio fijado, el registro se saca
así: el operador exporta en el anfitrión la cadena de la revisión de la KB
(`mae-daemon kb review export --kb-id <kb> --out <fichero>`), la comprueba
(`mae-daemon kb review verify --in <fichero> --key <clave>`), apunta su sha256 y pasa este lector
para el documento; quien revisa lee la tabla.

Uso:
    registro-revision.py --exportacion <export.jsonl> --vinculaciones <binding-list.tsv>
                         [--nombres <sujeto-nombre.tsv>] --nodo <node_id> --salida <fichero.org>

`--nombres` (opcional): «sujeto<TAB>nombre» por línea, sacado del proveedor de identidad por quien
exporta: la tabla de vinculaciones de MAE no lleva nombres. Su sha256 va en la cabecera.

Lo que hace y lo que no:
- Solo lee: la exportación (las líneas «header», «event» y «head» de MAE, daemon/src/review/chain.rs)
  y la tabla de vinculaciones (`mae-daemon binding list`). No abre ningún zócalo ni conexión, y escribe
  un fichero, el de `--salida` (no lo sobrescribe si ya existe).
- No comprueba ninguna firma ni la cadena: eso es `kb review verify`, que una persona pasa antes. La
  cabecera de la tabla lo dice, con el sha256 del fichero leído, cuántos eventos tiene y la cabeza
  exportada (su secuencia y su hora).
- No pierde nada: cada evento sale en la tabla del documento o en la lista de «no es de este
  documento», y la cuenta se dice (eventos leídos = filas + otros). Un tipo de evento que no conoce
  sale como desconocido, con su tipo tal cual. Una huella que no está en la tabla de vinculaciones sale
  como la huella, sin adivinar; dos cuentas con la misma huella es un error.
- Qué eventos son del documento: los que nombran el nodo, una de sus solicitudes o una de sus
  revisiones (las que una solicitud del nodo pide), en cualquier parte de su contenido.

Sale con 0 si escribió la tabla, 1 si los datos no se pueden leer (y no escribe nada), 2 si el uso es
incorrecto. Las huellas y los sujetos de las cuentas no son secretos; el contenido de los documentos no
va en la cadena de MAE.
"""
import argparse
import base64
import hashlib
import json
import os
import sys

# Los tipos de evento de MAE 0.14.346 (daemon/src/review, append_event): lo que dice cada uno. Otro
# tipo sale como desconocido, con el suyo, y nunca se quita.
TIPOS = {
    "authorship_attested": "atestigua la autoría",
    "request": "pide la revisión",
    "act": "acto",
    "approve": "aprueba",
    "reject": "rechaza",
    "withdraw": "retira",
    "enter_into_force": "pone en vigor",
    "derogate": "deroga",
    "attach": "adjunta",
    "rendered_pdf": "adjunta el PDF de la revisión",
    "signed_pdf": "adjunta el PDF firmado",
    "annul_attachment": "anula un adjunto",
    "code_set": "pone el código",
    "policy_changed": "cambia la política",
    "operator": "el operador",
    "import": "importa",
}
# Lo que se enseña del contenido de un evento, si lo tiene (en este orden); lo demás no se enseña en
# la fila, pero cuenta para saber de qué documento es.
CAMPOS = ("act", "kind", "state", "revision_id", "request_id", "node_id", "doc_code", "version",
          "author", "rendered_pdf_sha256", "sha256", "effective_at", "approval_record",
          "in_force_on_approval", "reason")


class DatosIlegibles(Exception):
    """La exportación o la tabla de vinculaciones no se pueden leer como se esperan."""


def leer_exportacion(texto):
    """(cabecera, [eventos decodificados], cabeza decodificada). Cada evento: su línea y su contenido."""
    lineas = [l for l in texto.splitlines() if l.strip()]
    if len(lineas) < 2:
        raise DatosIlegibles("la exportación no tiene cabecera y cabeza")
    try:
        filas = [json.loads(l) for l in lineas]
    except json.JSONDecodeError as e:
        raise DatosIlegibles(f"una línea no es JSON: {e}") from e
    cabecera, cuerpo, cabeza = filas[0], filas[1:-1], filas[-1]
    if not isinstance(cabecera, dict) or cabecera.get("type") != "header":
        raise DatosIlegibles("la primera línea no es la cabecera")
    if not isinstance(cabeza, dict) or cabeza.get("type") != "head":
        raise DatosIlegibles("la última línea no es la cabeza")
    eventos = []
    for n, f in enumerate(cuerpo, start=2):
        if not isinstance(f, dict) or f.get("type") != "event":
            raise DatosIlegibles(f"la línea {n} no es un evento")
        eventos.append({"linea": n, "fila": f, "contenido": decodificar(f.get("canonical"), n)})
    return cabecera, eventos, decodificar(cabeza.get("canonical"), len(lineas))


def decodificar(b64, n):
    try:
        v = json.loads(base64.b64decode(b64 or "", validate=True))
    except (ValueError, TypeError) as e:
        raise DatosIlegibles(f"la línea {n}: su contenido no se puede decodificar") from e
    if not isinstance(v, dict):
        raise DatosIlegibles(f"la línea {n}: su contenido no es un objeto")
    return v


def leer_vinculaciones(texto):
    """{huella: (emisor, sujeto)} de `binding list`. Dos cuentas con la misma huella: error."""
    lineas = [l for l in texto.splitlines() if l.strip()]
    if not lineas or lineas[0].split("\t")[:3] != ["issuer", "subject", "fingerprint"]:
        raise DatosIlegibles("la tabla de vinculaciones no empieza por su cabecera")
    cuentas = {}
    for l in lineas[1:]:
        c = l.split("\t")
        if len(c) < 3:
            raise DatosIlegibles(f"una fila de vinculaciones sin sus columnas: {l!r}")
        emisor, sujeto, huella = c[0], c[1], c[2]
        if huella in cuentas and cuentas[huella] != (emisor, sujeto):
            raise DatosIlegibles(f"la huella {huella} está vinculada a dos cuentas")
        cuentas[huella] = (emisor, sujeto)
    return cuentas


def textos(v):
    """Todos los textos de un valor JSON, en cualquier nivel."""
    if isinstance(v, str):
        yield v
    elif isinstance(v, dict):
        for x in v.values():
            yield from textos(x)
    elif isinstance(v, list):
        for x in v:
            yield from textos(x)


def identificadores(eventos, nodo):
    """El nodo, sus solicitudes y sus revisiones: lo que hace que un evento sea de este documento."""
    ids = {nodo}
    for e in eventos:
        p = e["contenido"].get("payload")
        if e["contenido"].get("kind") != "request" or not isinstance(p, dict):
            continue
        revs = [r for r in p.get("revisions") or [] if isinstance(r, dict)]
        if any(r.get("node_id") == nodo for r in revs):
            if isinstance(p.get("request_id"), str):
                ids.add(p["request_id"])
            ids.update(r["revision_id"] for r in revs
                       if r.get("node_id") == nodo and isinstance(r.get("revision_id"), str))
    return ids


def leer_nombres(texto):
    """{sujeto: nombre} de «sujeto<TAB>nombre» por línea (lo escribe scripts/nombres-idp.py). Un
    sujeto dos veces, aunque sea con el mismo nombre: error (una línea de más pondría un acto a nombre
    de otra persona)."""
    nombres = {}
    for l in texto.splitlines():
        if not l.strip():
            continue
        c = l.split("\t")
        if len(c) != 2 or not c[0] or not c[1]:
            raise DatosIlegibles(f"una fila de nombres sin «sujeto<TAB>nombre»: {l!r}")
        if c[0] in nombres:
            raise DatosIlegibles(f"el sujeto {c[0]} está dos veces en los nombres")
        nombres[c[0]] = c[1]
    return nombres


def nombres_repetidos(nombres):
    """Los nombres que llevan dos sujetos distintos (dos personas con el mismo nombre)."""
    vistos = {}
    for sujeto, nombre in nombres.items():
        vistos.setdefault(nombre, []).append(sujeto)
    return {n for n, ss in vistos.items() if len(ss) > 1}


def quien(actor, cuentas, nombres=None):
    """Quién hizo el evento. El actor de MAE es un objeto (kind, principal, iss, sub): una persona, por
    su huella (principal) en la tabla de vinculaciones; sin fila, la huella tal cual, sin adivinar. Si
    el evento dice otro sujeto que la tabla, se dicen los dos. El operador, como operador."""
    if isinstance(actor, str):
        actor = {"principal": actor}
    if not isinstance(actor, dict):
        return "(sin actor)"
    if actor.get("kind") == "operator":
        usuario = actor.get("os_user")
        return "el operador" + (f" ({usuario})" if isinstance(usuario, str) and usuario else "")
    huella = actor.get("principal")
    if not isinstance(huella, str) or huella == "":
        return "(sin actor)"
    c = cuentas.get(huella)
    if c is None:
        return f"sin vincular ({huella})"
    nombre = (nombres or {}).get(c[1], "(sin nombre)")
    if nombre in nombres_repetidos(nombres or {}):
        nombre += " [¡mismo nombre que otra persona: mirar el sujeto!]"
    texto = f"{nombre} (sujeto {c[1]}, de {c[0]}; huella {huella})"
    sub = actor.get("sub")
    if isinstance(sub, str) and sub != c[1]:
        texto += f" [el evento dice el sujeto {sub}]"
    return texto


def excepcion(contenido):
    """El acto que siguió tras un freno (MAE PR-5), dicho por lo que hizo y con
    su motivo: «revisado por su autor, motivo: …», «aprobado por su autor, motivo: …», «puesto en
    vigor por su autor, motivo: …»; los autores
    sin saber, igual. Nunca dentro de un acto de siempre: va en su columna. Vacío si no lo hubo."""
    p = contenido.get("payload")
    o = p.get("override") if isinstance(p, dict) else None
    if not isinstance(o, dict):
        return ""
    tipo = contenido.get("kind")
    if tipo == "act" and p.get("act") == "reviewed":
        verbo = "revisado"
    elif tipo == "approve":
        verbo = "aprobado"
    elif tipo == "enter_into_force":
        verbo = "puesto en vigor"
    else:
        verbo = f"{TIPOS.get(tipo, tipo)} (hecho)"
    partes = []
    if o.get("self_approval"):
        partes.append(f"{verbo} por su autor")
    if o.get("unknown_authors"):
        partes.append(f"{verbo} con los autores sin saber")
    if not partes:
        partes.append(f"{verbo} con una excepción")
    return f"{', '.join(partes)}, motivo: {o.get('reason')}"


def detalle(payload):
    if not isinstance(payload, dict):
        return ""
    return "; ".join(f"{k}={payload[k]}" for k in CAMPOS
                     if k in payload and isinstance(payload[k], (str, int, bool)))


def personas_distintas(eventos):
    """Cuántas personas distintas (por su huella: el principal de un actor «person») hicieron algo en
    estos eventos. El operador no cuenta: no es una persona del documento."""
    huellas = set()
    for e in eventos:
        a = e["contenido"].get("actor")
        if isinstance(a, dict) and a.get("kind") == "person" and isinstance(a.get("principal"), str):
            huellas.add(a["principal"])
    return len(huellas)


def celda(t):
    return str(t).replace("|", "¦").replace("\n", " ")


def que(contenido):
    """Lo que hizo el evento, con un verbo por tipo (y por acto: «revisa»); otro, tal como viene."""
    tipo = contenido.get("kind")
    p = contenido.get("payload")
    if tipo == "act" and isinstance(p, dict):
        acto = p.get("act")
        return "revisa" if acto == "reviewed" else f"acto: {acto!r}"
    nombre = TIPOS.get(tipo) if isinstance(tipo, str) else None
    return nombre if nombre is not None else f"desconocido: {tipo!r}"


def tabla(exportacion, vinculaciones, nodo, nombres_tsv=None):
    """El texto (org) del registro de `nodo`, de los bytes de la exportación, de la tabla de
    vinculaciones y, si los hay, de los nombres."""
    cabecera, eventos, cabeza = leer_exportacion(exportacion.decode("utf-8"))
    cuentas = leer_vinculaciones(vinculaciones.decode("utf-8"))
    nombres = None if nombres_tsv is None else leer_nombres(nombres_tsv.decode("utf-8"))
    ids = identificadores(eventos, nodo)
    suyos, otros = [], []
    for e in eventos:
        c = e["contenido"]
        (suyos if ids & set(textos(c.get("payload"))) else otros).append(e)
    if len(suyos) + len(otros) != len(eventos):
        raise DatosIlegibles("la cuenta de los eventos no sale")
    personas = personas_distintas(suyos)
    # Un fichero de nombres que no nombra a nadie del documento: casi siempre, otro modo de sujeto en el
    # proveedor (el sujeto no es el uid). Se dice, para que nadie lea «(sin nombre)» como un dato.
    sujetos = {cuentas[a["principal"]][1] for a in (e["contenido"].get("actor") for e in suyos)
               if isinstance(a, dict) and a.get("kind") == "person" and a.get("principal") in cuentas}
    sin_ninguno = nombres is not None and bool(sujetos) and not (sujetos & set(nombres))
    out = [
        f"#+title: Registro de la revisión de {nodo}",
        "",
        f"- Exportación leída: sha256 {hashlib.sha256(exportacion).hexdigest()}",
        f"- Vinculaciones (mae-daemon binding list): sha256 {hashlib.sha256(vinculaciones).hexdigest()}",
        "- Nombres: " + ("ninguno (cada persona, por su sujeto)" if nombres_tsv is None
                         else f"sha256 {hashlib.sha256(nombres_tsv).hexdigest()}. Los nombres salen de "
                         "ese fichero (del proveedor de identidad, scripts/nombres-idp.py), no de la cadena "
                         "firmada: son una etiqueta junto al sujeto, que es lo que firma MAE."),
        f"- KB: {cabecera.get('kb_id')}; clave del demonio (de la cabecera): {cabecera.get('daemon_key')}",
        f"- Eventos leídos: {len(eventos)}; de este documento: {len(suyos)}; de otros: {len(otros)}",
        f"- Cabeza exportada: secuencia {cabeza.get('seq')}, firmada a las {cabeza.get('signed_at')}",
        *(["- AVISO: ningún sujeto del documento está en el fichero de nombres: ¿otro sub_mode en el "
            "proveedor? (scripts/nombres-idp.py da el uid, que es el sujeto con hashed_user_id)."]
          if sin_ninguno else []),
        f"- Personas distintas que actuaron sobre el documento (de la cadena, por su huella; sin contar al "
        f"operador que atestigua la autoría): {personas}",
        "- Una persona pasó `mae-daemon kb review verify` sobre la exportación antes de esto; este lector no "
        "comprueba firmas ni la cadena.",
        "",
        "| seq | hora | qué | quién | excepción | detalle |",
        "|-----+------+-----+-------+-----------+---------|",
    ]
    for e in suyos:
        c = e["contenido"]
        out.append(f"| {celda(c.get('seq'))} | {celda(c.get('at'))} | {celda(que(c))} "
                   f"| {celda(quien(c.get('actor'), cuentas, nombres))} | {celda(excepcion(c))} "
                   f"| {celda(detalle(c.get('payload')))} |")
    out += ["", "No es de este documento:", ""]
    out += [f"- seq {e['contenido'].get('seq')}: {e['contenido'].get('kind')!r}" for e in otros] or ["- (ninguno)"]
    return "\n".join(out) + "\n"


def main(argv):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--exportacion", required=True)
    p.add_argument("--vinculaciones", required=True)
    p.add_argument("--nombres")
    p.add_argument("--nodo", required=True)
    p.add_argument("--salida", required=True)
    try:
        a = p.parse_args(argv)
    except SystemExit as e:
        return 0 if e.code == 0 else 2
    try:
        with open(a.exportacion, "rb") as f:
            exportacion = f.read()
        with open(a.vinculaciones, "rb") as f:
            vinculaciones = f.read()
        nombres = None
        if a.nombres is not None:
            with open(a.nombres, "rb") as f:
                nombres = f.read()
        texto = tabla(exportacion, vinculaciones, a.nodo, nombres)
    except (OSError, UnicodeDecodeError, DatosIlegibles) as e:
        print(f"registro-revision: {e}", file=sys.stderr)
        return 1
    try:
        fd = os.open(a.salida, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except OSError as e:
        print(f"registro-revision: {e}", file=sys.stderr)
        return 1
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(texto)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
