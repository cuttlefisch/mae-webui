# Seguridad

## Cómo informar de una vulnerabilidad

**No abras una incidencia pública.** Usa la notificación privada de GitHub: pestaña *Security* del repositorio,
*Report a vulnerability*. Solo quienes mantienen el proyecto la ven.

Di, si puedes:
- qué parte (el editor del navegador, el servidor, la sesión, la pasarela al demonio…) y qué versión o commit;
- cómo reproducirlo, y qué consigue quien lo aprovecha;
- si ya es público en algún sitio.

Respondemos en cuanto podamos, decimos si lo confirmamos y acordamos contigo cuándo se publica el arreglo.

## Lo que no es de este repositorio

mae-web habla con [MAE](https://github.com/cuttlefisch/mae) (`mae-daemon`), que guarda las bases de conocimiento,
aplica los permisos y firma la historia. Una vulnerabilidad del demonio se notifica, también en privado, en el
repositorio de MAE.

## Versiones

Se mantiene la rama `main`. Las correcciones de seguridad salen en `main`; no hay ramas de versiones anteriores.

---

**In English:** do not open a public issue. Report vulnerabilities privately through GitHub's *Security* tab
(*Report a vulnerability*). Vulnerabilities in the MAE daemon go to the MAE repository, privately too. Only
`main` is maintained.
