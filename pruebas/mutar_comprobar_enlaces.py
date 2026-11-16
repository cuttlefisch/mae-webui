# SPDX-License-Identifier: GPL-3.0-or-later
"""Mutantes de scripts/comprobar-enlaces.py: cada uno quita un mecanismo y su prueba tiene que caer.

ADR-0013: una prueba que no cae cuando se rompe su mecanismo no prueba nada. Cada entrada de M
sustituye un fragmento del comprobador (que tiene que aparecer una sola vez) y dice la prueba que
lo guarda («Clase.prueba» de test_comprobar_enlaces.py). También los de las otras comprobaciones en
Python que no tienen corredor propio (M_PRUEBAS): cada entrada dice su fichero, el fragmento, el
cambio y la prueba que tiene que caer («fichero.py:Clase.prueba»).

Cada mutante corre en una copia (pruebas/ y el comprobador) solo su prueba, parando en el primer
fallo, y en un proceso aparte. Antes, sin mutar, cada prueba nombrada tiene que pasar (la línea
base): si no, no se muta nada. Los veredictos:
- MUERTO: la prueba falla por una aserción (y solo así: una salida distinta de 0 no basta);
- NO VIABLE: el mutante no carga (el comprobador no compila o no se importa, o la prueba no se
  puede importar);
- ERROR: la prueba lanza otra excepción, o no corre ninguna (el nombre ya no casa);
- VIVO: la prueba pasa.
Sale con 1 si alguno no sale MUERTO, si un fragmento ya no está o si la línea base no pasa.

El corredor está en pruebas/corredor_enlaces.py.

Uso: python3 pruebas/mutar_comprobar_enlaces.py [RAIZ] [nombre-de-mutante ...]
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corredor_enlaces  # noqa: E402

# nombre: (fragmento del comprobador, sustituto, la prueba que lo guarda: «Clase.prueba»)
M = {
 # resolución de rutas
 "ruta siempre válida": ('    resuelto, motivo = repo.resolver(rel, ruta)\n    if motivo:\n        return motivo', '    resuelto, motivo = repo.resolver(rel, ruta)\n    if False:\n        return motivo', 'ComprobarEnlaces.test_barra_final_en_un_fichero_falla'),
 "sin comprobar salida": ('        if destino == ".." or destino.startswith("../"):', '        if False:', 'ComprobarEnlaces.test_ruta_relativa_al_fichero_que_enlaza'),
 "existencia en disco basta": ('        es_fichero = destino in self.ficheros', '        es_fichero = os.path.exists(os.path.join(self.raiz, destino))', 'ComprobarEnlaces.test_enlace_simbolico_roto_falla'),
 "relativo a la raíz": ('os.path.join(os.path.dirname(rel_origen), ruta)', 'os.path.join("", ruta)', 'ComprobarEnlaces.test_enlace_a_la_raiz'),
 "absoluta sin rechazar": ('        if ruta.startswith("~") or os.path.isabs(ruta):', '        if False:', 'ComprobarEnlaces.test_ruta_absoluta_o_personal_falla'),
 "raíz sin normalizar": ('        if destino == ".":\n            destino = ""', '        if False:\n            destino = ""', 'ComprobarEnlaces.test_enlace_a_la_raiz'),
 "enlace simbólico fuera aceptado": ('        if not self.dentro(destino):', '        if False:', 'ComprobarEnlaces.test_enlace_simbolico_que_sale_falla'),
 "enlace simbólico roto aceptado": ('        if not os.path.exists(os.path.join(self.raiz, destino)):\n            return None, "es un enlace simbólico roto"', '        if False:\n            return None, "es un enlace simbólico roto"', 'ComprobarEnlaces.test_enlace_simbolico_roto_falla'),
 "barra final aceptada": ('        if ruta.endswith("/") and not es_directorio:', '        if False:', 'ComprobarEnlaces.test_barra_final_en_un_fichero_falla'),
 "ruta vacía aceptada": ('        if not ancla:\n            return "ruta vacía"', '        if not ancla:\n            return None', 'ComprobarEnlaces.test_file_vacio_falla'),
 "ignorados revisados": ('"--others", "--exclude-standard"]', '"--others"]', 'ComprobarEnlaces.test_fichero_ignorado_falla_aunque_exista'),
 "borrados cuentan": ('    return {r for r in rutas if os.path.lexists(os.path.join(raiz, r))}', '    return rutas', 'ComprobarEnlaces.test_fichero_borrado_sin_git_add'),
 # lo que no es un enlace
 "sin quitar verbatim": ('        return EN_LINEA.sub(lambda m: " " * len(m.group(0)), segmento)', '        return segmento', 'ComprobarEnlaces.test_delimitadores_del_verbatim'),
 "verbatim cruza celdas": ('    if linea.lstrip().startswith("|"):', '    if False:', 'ComprobarEnlaces.test_verbatim_no_cruza_celdas'),
 "verbatim sin delimitador previo": ('(?:(?<=^)|(?<=[\\s\\-(\'\\"{]))', '', 'ComprobarEnlaces.test_delimitadores_del_verbatim'),
 "verbatim sin delimitador final": ('(?=$|[\\s\\-.,:!?;\'\\")}\\\\\\[])', '', 'ComprobarEnlaces.test_delimitadores_del_verbatim'),
 "sin quitar bloques": ('            if inicio.group(1).lower() in BLOQUES_LITERALES:', '            if False:', 'ComprobarEnlaces.test_bloque_en_mayusculas_no_es_un_enlace'),
 "todos los bloques literales": ('            if inicio.group(1).lower() in BLOQUES_LITERALES:', '            if True:', 'ComprobarEnlaces.test_bloque_de_cita_se_comprueba'),
 "bloques sensibles a mayúsculas": ('BLOQUE_INICIO = re.compile(r"^\\s*#\\+begin_(\\w+)", re.I)', 'BLOQUE_INICIO = re.compile(r"^\\s*#\\+begin_(\\w+)")', 'ComprobarEnlaces.test_bloque_en_mayusculas_no_es_un_enlace'),
 "cualquier fin cierra": ('            if fin and fin.group(1).lower() == abierto[0]:', '            if fin:', 'ComprobarEnlaces.test_el_fin_de_bloque_tiene_que_ser_el_suyo'),
 "bloque sin cerrar aceptado": ('    if abierto:\n        fallos.append', '    if False:\n        fallos.append', 'ComprobarEnlaces.test_bloque_sin_cerrar_falla'),
 "anchura fija comprobada": ('        if BLOQUE_FIN.match(linea) or LINEA_LITERAL.match(linea):', '        if BLOQUE_FIN.match(linea):', 'ComprobarEnlaces.test_anchura_fija_y_comentarios_no_son_enlaces'),
 "ids del texto crudo": ('        ids.update(DEFINICION_ID.findall(limpio))', '        ids.update(DEFINICION_ID.findall(textos[rel]))', 'ComprobarEnlaces.test_fichero_que_no_es_utf8_falla_sin_traza'),
 # forma de los enlaces
 "descripción voraz cruza enlaces": ('(?:\\[((?:(?!\\[\\[).)*?)\\])?', '(?:\\[(.*?)\\])?', 'ComprobarEnlaces.test_enlace_sin_cerrar_no_se_traga_el_siguiente'),
 "sin escapes en el destino": ('ESCAPE.sub(r"\\1", m.group(1)).strip()', 'm.group(1).strip()', 'ComprobarEnlaces.test_destino_con_corchete_escapado_se_comprueba'),
 "corchetes sueltos aceptados": ('            fallos.append(f"{rel}:{linea}: «[[» que no forma', '            None and fallos.append(f"{rel}:{linea}: «[[» que no forma', 'ComprobarEnlaces.test_corchetes_que_no_forman_enlace_fallan'),
 "sin enlaces entre ángulos": ('        for m in ENLACE_ANGULOS.finditer(limpio):', '        for m in []:', 'ComprobarEnlaces.test_enlaces_entre_angulos_y_sueltos'),
 "sin enlaces sueltos": ('        for m in ENLACE_SUELTO.finditer(limpio):', '        for m in []:', 'ComprobarEnlaces.test_enlaces_entre_angulos_y_sueltos'),
 "puntuación en el enlace suelto": ('m.group(1).rstrip(".,;:!?\'\\"")', 'm.group(1)', 'ComprobarEnlaces.test_enlaces_entre_angulos_y_sueltos'),
 "línea mal contada": ('            linea = limpios[rel].count("\\n", 0, inicio) + 1', '            linea = limpios[rel].count("\\n", 0, inicio)', 'ComprobarEnlaces.test_bloque_de_cita_se_comprueba'),
 # anclas
 "ancla encabezado sin comprobar": ('            return f"no hay ningún encabezado', '            return None and f"no hay ningún encabezado', 'ComprobarEnlaces.test_ancla_de_encabezado_en_otro_fichero'),
 "ancla custom_id sin comprobar": ('            return f"no hay ningún CUSTOM_ID', '            return None and f"no hay ningún CUSTOM_ID', 'ComprobarEnlaces.test_ancla_custom_id_en_otro_fichero'),
 "opción de búsqueda aceptada": ('    return f"la opción de búsqueda', '    return None and f"la opción de búsqueda', 'ComprobarEnlaces.test_opcion_de_busqueda_no_comprobable_falla'),
 "ancla en no-org": ('        if resuelto not in repo.ficheros or not resuelto.endswith(".org") \\\n                or not os.path.isfile(os.path.join(repo.raiz, resuelto)):', '        if not resuelto.endswith(".org"):', 'ComprobarEnlaces.test_ancla_en_un_directorio_acabado_en_org_falla'),
 "sin palabras TODO del fichero": ('                palabras.add(re.sub(r"\\(.*\\)$", "", p))', '                pass', 'ComprobarEnlaces.test_encabezados_con_palabras_y_contadores'),
 "sin DONE": ('    palabras = {"TODO", "DONE", "COMMENT"}', '    palabras = {"TODO", "COMMENT"}', 'ComprobarEnlaces.test_encabezados_con_palabras_y_contadores'),
 "sin quitar prioridad": ('    return PRIORIDAD.sub("", crudo).strip()', '    return crudo.strip()', 'ComprobarEnlaces.test_ancla_en_el_mismo_fichero'),
 "sin quitar etiquetas": ('    crudo = ETIQUETAS_FINAL.sub("", crudo.strip())', '    crudo = crudo.strip()', 'ComprobarEnlaces.test_ancla_en_el_mismo_fichero'),
 "sin quitar contador": ('    crudo = CONTADOR_FINAL.sub("", crudo)', '    pass', 'ComprobarEnlaces.test_encabezados_con_palabras_y_contadores'),
 # tipos
 "id sin comprobar": ('            return "ningún fichero del repositorio define ese :ID:"', '            return None', 'ComprobarEnlaces.test_id_definido_pasa_e_inexistente_falla'),
 "tipo desconocido aceptado": ('        return "tipo de enlace no reconocido', '        return None and "tipo de enlace no reconocido', 'ComprobarEnlaces.test_tipo_desconocido_falla'),
 "URL comprobada": ('    if destino.startswith(SIN_COMPROBAR):\n        return None', '    if False:\n        return None', 'ComprobarEnlaces.test_url_no_se_comprueba'),
 "sin rutas sin esquema": ('    elif destino.startswith(("./", "../", "/", "~")):\n        ruta = destino', '    elif False:\n        ruta = destino', 'ComprobarEnlaces.test_ruta_sin_esquema_se_comprueba'),
 # lectura y salida
 "no UTF-8 sin informar": ('        except NoLegible as e:\n            fallos.append(f"{rel}: {e}")\n            continue', '        except NoLegible as e:\n            continue', 'ComprobarEnlaces.test_fichero_que_no_es_utf8_falla_sin_traza'),
 "sin org pasa": ('        print("\\nNo hay ningún fichero org: ¿raíz equivocada?")\n        return 1', '        print("\\nNo hay ningún fichero org: ¿raíz equivocada?")\n        return 0', 'ComprobarEnlaces.test_sin_ficheros_org_falla'),
 "fallos salen 0": ('        print(f"\\n{len(fallos)} fallo(s).")\n        return 1', '        print(f"\\n{len(fallos)} fallo(s).")\n        return 0', 'ComprobarEnlaces.test_ancla_custom_id_en_otro_fichero'),
}
# Las anclas de pruebas/test_mutantes_anclas.py y el propio corredor: que caiga si deja pasar lo que
# tiene que ver. nombre: (fichero, fragmento, sustituto, «fichero.py:Clase.prueba»)
M_PRUEBAS = {
 "anclas: una que está dos veces vale": ("pruebas/test_mutantes_anclas.py", "            if veces != 1:", "            if veces == 0:", 'test_mutantes_anclas.py:Comprobador.test_un_ancla_dos_veces_falla'),
 "anclas: una que no está vale": ("pruebas/test_mutantes_anclas.py", "            if veces != 1:", "            if veces > 1:", 'test_mutantes_anclas.py:Comprobador.test_cada_lista_M_y_M_algo_se_lee_y_sin_importarla'),
 "anclas: un nombre repetido vale": ("pruebas/test_mutantes_anclas.py", '                    problemas.append(f"{lista}: el mutante «{n}» está más de una vez")\n', "                    pass\n", 'test_mutantes_anclas.py:Comprobador.test_un_nombre_repetido_falla'),
 "anclas: solo la lista M": ("pruebas/test_mutantes_anclas.py", '(destino.id == "M" or destino.id.startswith("M_"))', '(destino.id == "M")', 'test_mutantes_anclas.py:Comprobador.test_cada_lista_M_y_M_algo_se_lee_y_sin_importarla'),
 # los corredores de mutantes (pruebas/mutar_*.py), contra pruebas/test_mutar.py
 'corredor: la del registro primero solo si es unitaria': ('pruebas/mutar_mae_org.py',
  '    if asesino:\n        caidas = asesino_primero(d, asesino, suite)',
  '    if asesino and asesino.get("suite") == "unidad":\n        caidas = asesino_primero(d, asesino, suite)',
  'test_mutar.py:Suites.test_primero_la_prueba_que_lo_mato_de_cualquier_suite'),
 'corredor (demonio): la del registro primero solo si es unitaria': ('pruebas/mutar_demonio.py',
  '    if asesino:\n        caidas = base.asesino_primero(d, asesino, suite)',
  '    if asesino and asesino.get("suite") == "unidad":\n        caidas = base.asesino_primero(d, asesino, suite)',
  'test_mutar.py:Suites.test_primero_la_prueba_que_lo_mato_de_cualquier_suite'),
 'corredor: la del registro decide aunque no caiga': ('pruebas/mutar_mae_org.py',
  '        caidas = asesino_primero(d, asesino, suite)\n        if caidas:\n            return caidas, []',
  '        caidas = asesino_primero(d, asesino, suite)\n        return caidas, []',
  'test_mutar.py:Suites.test_si_la_prueba_del_registro_no_cae_siguen_todas_las_suites'),
 'corredor (demonio): la del registro decide aunque no caiga': ('pruebas/mutar_demonio.py',
  '        caidas = base.asesino_primero(d, asesino, suite)\n        if caidas:\n            return caidas, []',
  '        caidas = base.asesino_primero(d, asesino, suite)\n        return caidas, []',
  'test_mutar.py:Suites.test_si_la_prueba_del_registro_no_cae_siguen_todas_las_suites'),
 'corredor: vivo con pruebas de menos': ('pruebas/mutar_mae_org.py',
  '        if (menos := menos_pruebas(suite, v.pasaron)):',
  '        if False:',
  'test_mutar.py:Suites.test_nunca_vivo_sin_todas_las_suites'),
 'corredor: vivo tras la primera suite que pasa': ('pruebas/mutar_mae_org.py',
  '            return [], [menos]\n    return [], []',
  '            return [], [menos]\n        return [], []\n    return [], []',
  'test_mutar.py:Suites.test_nunca_vivo_sin_todas_las_suites'),
 'corredor: un mutante pone la línea base': ('pruebas/mutar_mae_org.py',
  '    if suite not in LINEA_BASE:\n        raise RuntimeError',
  '    if LINEA_BASE.setdefault(suite, set(pasaron)) is None:\n        raise RuntimeError',
  'test_mutar.py:LineaBase.test_un_mutante_nunca_pone_la_linea_base'),
 'corredor: las relacionadas sin línea base': ('pruebas/mutar_mae_org.py',
  '    asegurar_base("unidad")\n    salida = os.path.join(d, "vitest-relacionadas.json")',
  '    salida = os.path.join(d, "vitest-relacionadas.json")',
  'test_mutar.py:Suites.test_un_mutante_que_no_carga_es_no_viable'),
 'corredor: la línea base en cada mutante': ('pruebas/mutar_mae_org.py',
  '            if suite in self.hechas:\n',
  '            if False:\n',
  'test_mutar.py:Suites.test_la_linea_base_una_vez_por_pasada_y_solo_de_las_suites_que_hacen_falta'),
 'corredor: lo que no carga cuenta como muerto': ('pruebas/mutar_mae_org.py',
  '            estado = (MUERTO if caidas else NO_VIABLE if no_viable else ERROR if errores',
  '            estado = (MUERTO if caidas or no_viable else ERROR if errores',
  'test_mutar.py:Mutantes.test_los_veredictos_aparte'),
 'corredor: un fichero que no carga no se distingue': ('pruebas/mutar_mae_org.py',
  '                  if tf.get("status") == "failed" and not tf.get("assertionResults")]',
  '                  if False]',
  'test_mutar.py:Veredictos.test_un_fichero_que_no_carga_es_no_viable_y_no_una_muerte'),
 'corredor: sin resultado no se repite': ('pruebas/mutar_mae_org.py',
  '        for n in (1, 2):',
  '        for n in (1,):',
  'test_mutar.py:Mutantes.test_sin_resultado_se_repite_una_vez'),
 'corredor: un proceso matado no se mira': ('pruebas/mutar_mae_org.py',
  '            if estado != VIVO and (oom or _MEDIDA.senal):',
  '            if estado != VIVO and oom:',
  'test_mutar.py:Mutantes.test_sin_resultado_se_repite_una_vez'),
 'corredor: un vivo con un proceso matado se repite': ('pruebas/mutar_mae_org.py',
  '            if estado != VIVO and (oom or _MEDIDA.senal):',
  '            if oom or _MEDIDA.senal:',
  'test_mutar.py:Mutantes.test_un_vivo_no_se_repite_aunque_muera_un_proceso'),
 'corredor: la falta de memoria no se mira': ('pruebas/mutar_mae_org.py',
  '            oom = (oom_despues - oom_antes if None not in (oom_antes, oom_despues) else 0)',
  '            oom = 0',
  'test_mutar.py:Memoria.test_un_oom_kill_durante_un_mutante_lo_repite_una_vez'),
 'corredor: continuar con otro árbol': ('pruebas/mutar_mae_org.py',
  ' and r.get("huella") == huella\n',
  '\n',
  'test_mutar.py:Mutantes.test_continuar_se_salta_lo_que_ya_tiene_veredicto_final_con_el_mismo_arbol'),
 'corredor: continuar se salta lo que no es final': ('pruebas/mutar_mae_org.py',
  '            if r.get("resultado") in FINALES:',
  '            if True:',
  'test_mutar.py:Mutantes.test_continuar_se_salta_lo_que_ya_tiene_veredicto_final_con_el_mismo_arbol'),
 'corredor: continuar con otra entrada': ('pruebas/mutar_mae_org.py',
  ' and r.get("definicion") == definicion(mutantes[n])):',
  '):',
  'test_mutar.py:Mutantes.test_continuar_se_salta_lo_que_ya_tiene_veredicto_final_con_el_mismo_arbol'),
 'corredor: sin línea de resultados': ('pruebas/mutar_mae_org.py',
  '            anadir_resultado(resultados, fila)\n',
  '',
  'test_mutar.py:Mutantes.test_una_linea_de_resultados_por_mutante_en_cuanto_se_sabe'),
 'corredor: los muertos de una pasada parada se apuntan': ('pruebas/mutar_mae_org.py',
  '                muertos[nombre] = quien  # se escribe al final, si la pasada acaba entera',
  '                apuntar_matanzas(registro, {nombre: quien})',
  'test_mutar.py:Mutantes.test_parada_a_medias_no_deja_muertos'),
 'corredor: el registro de asesinos cuenta como común': ('pruebas/mutar_mae_org.py',
  '    if ruta.startswith(DIR_REGISTROS):\n        return False\n',
  '',
  'test_mutar.py:Elegir.test_el_registro_de_asesinos_no_es_comun'),
 'corredor: la huella con los registros': ('pruebas/mutar_mae_org.py',
  '        if rel.startswith(DIR_REGISTROS):\n            continue\n',
  '',
  'test_mutar.py:Huella.test_cambia_con_el_arbol_y_no_con_los_registros'),
 'corredor: el patrón sin anclar': ('pruebas/mutar_mae_org.py',
  '    return f"^{escapado}$" if exacto else escapado',
  '    return escapado',
  'test_mutar.py:Veredictos.test_el_patron_solo_casa_con_el_nombre'),
 'corredor: el punto del patrón sin escapar': ('pruebas/mutar_mae_org.py',
  'if c in "\\\\^$.*+?()[]{}|/"',
  'if c in "\\\\^$*+?()[]{}|/"',
  'test_mutar.py:Veredictos.test_el_patron_solo_casa_con_el_nombre'),
 'corredor: el resumen sin ordenar': ('pruebas/mutar_mae_org.py',
  'sorted(filas, key=lambda f: -f["total_s"])[:n]',
  'filas[:n]',
  'test_mutar.py:Mutantes.test_el_resumen_dice_los_mas_lentos_y_el_tiempo_por_fase'),
 'corredor: el asesino del registro que ya no está se usa': ('pruebas/mutar_mae_org.py',
  '        if asesino is not None and not asesino_vale(asesino):',
  '        if False:',
  'test_mutar.py:Mutantes.test_el_registro_llega_a_correr_fn'),
 'enlaces: cualquier fallo es muerto': ('pruebas/corredor_enlaces.py',
  '        return ERROR, f"{ident} lanza',
  '        return MUERTO, f"{ident} lanza',
  'test_mutar.py:Enlaces.test_solo_una_asercion_que_falla_es_muerto'),
 'enlaces: lo que no carga es muerto': ('pruebas/corredor_enlaces.py',
  '        return NO_VIABLE, f"no carga: {r[\'carga\']}"',
  '        return MUERTO, f"no carga: {r[\'carga\']}"',
  'test_mutar.py:Enlaces.test_solo_una_asercion_que_falla_es_muerto'),
 'enlaces: sin mirar si el comprobador carga': ('pruebas/corredor_enlaces.py',
  '        if fichero == COMPROBADOR and (motivo := carga_el_comprobador(d)):',
  '        if False:',
  'test_mutar.py:Enlaces.test_cada_mutante_con_su_veredicto_de_verdad'),
 'enlaces: todo el fichero de pruebas': ('pruebas/corredor_enlaces.py',
  '    ident = f"{fichero[:-3]}.{nombre}"',
  '    ident = fichero[:-3]',
  'test_mutar.py:Enlaces.test_cada_mutante_con_su_veredicto_de_verdad'),
 'enlaces: sin línea base': ('pruebas/corredor_enlaces.py',
  '    malas = linea_base(wt, [todas[n][3] for n in elegidos])',
  '    malas = []',
  'test_mutar.py:Enlaces.test_sin_mutar_la_prueba_tiene_que_pasar'),
 'enlaces: una prueba que no corre pasa la línea base': ('pruebas/corredor_enlaces.py',
  '    if not r.get("corridas"):\n        return ERROR',
  '    if False:\n        return ERROR',
  'test_mutar.py:Enlaces.test_solo_una_asercion_que_falla_es_muerto'), 'corredor (demonio): guardar lo de una copia borrada lanza': ('pruebas/mutar_demonio.py',
  '    if not os.path.isdir(d):\n        return f"(la copia {d} ya no está)"  # alguien la borró: no puede tumbar la pasada\n',
  '',
  'test_mutar.py:CopiaBorrada.test_guardar_lo_de_una_copia_que_ya_no_esta_no_tumba_la_pasada'),
 'corredor: guardar los informes de una copia borrada lanza': ('pruebas/mutar_mae_org.py',
  '    if not os.path.isdir(d):\n        return f"(la copia {d} ya no está)"\n    destino',
  '    destino',
  'test_mutar.py:CopiaBorrada.test_guardar_lo_de_una_copia_que_ya_no_esta_no_tumba_la_pasada'), 'corredor: un sustituto suelto en el mensaje para la pasada': ('pruebas/mutar_mae_org.py',
  '        texto.encode("utf-8")\n    except UnicodeEncodeError:\n        texto = json.dumps(valor, **k)\n',
  '        pass\n    except UnicodeEncodeError:\n        texto = json.dumps(valor, **k)\n',
  'test_mutar.py:Mutantes.test_un_mensaje_con_un_sustituto_suelto_se_escribe'),
}


if __name__ == "__main__":
    sys.exit(corredor_enlaces.main(sys.argv[1:], M, M_PRUEBAS))
