# Avisos de terceros

El código y la documentación propios de RTFM se distribuyen bajo Apache-2.0 conforme a
`LICENSE`. La imagen OCI es una distribución colectiva que también contiene programas,
bibliotecas y recursos web de terceros; la etiqueta OCI `org.opencontainers.image.licenses`
describe RTFM y no sustituye las licencias de esos componentes.

## Dónde se conservan los términos

- `/app/NPM_THIRD_PARTY_LICENSES.txt` contiene el inventario y los textos de licencia/NOTICE de
  todos los paquetes npm de producción instalados desde `web/package-lock.json`. El build lo
  genera de forma determinista y falla si un paquete no aporta un texto.
- `/app/PYTHON_THIRD_PARTY_LICENSES.txt` contiene el inventario y los textos suministrados por
  todas las distribuciones Python instaladas. Los originales permanecen además en sus
  directorios `*.dist-info` bajo `/usr/local/lib/python3.12/site-packages`.
- `/app/licenses/git-COPYING` y `/app/licenses/iproute2-COPYING` son copias fijadas por
  checksum de los términos upstream de Git e iproute2 incluidos en la imagen.
- Geist, Geist Mono, DM Sans e Instrument Serif se sirven desde RTFM. Las fuentes y sus
  licencias SIL OFL 1.1 se conservan en `web/src/assets/fonts/`. La imagen sirve los textos de
  licencia en `/licenses/`. Fuentes originales en [Geist](https://github.com/google/fonts/tree/main/ofl/geist),
  [Geist Mono](https://github.com/google/fonts/tree/main/ofl/geistmono),
  [DM Sans](https://github.com/google/fonts/tree/main/ofl/dmsans) e
  [Instrument Serif](https://github.com/google/fonts/tree/main/ofl/instrumentserif).
- Cada release pública adjunta `alpine-copyleft-sources.tar.gz`, un archivo reproducible con
  las recetas, parches y fuentes exactos de Alpine de todos los paquetes de la imagen
  `linux/amd64` con licencias recíprocas (GPL, LGPL y MPL-2.0), y su suma SHA-256. Su
  `metadata/` identifica la imagen y relaciona cada paquete con su receta.

## Componentes directos principales

| Componente | Versión fijada | Licencia declarada |
| --- | --- | --- |
| RTFM (código y documentación propios) | la de `VERSION` | `Apache-2.0` |
| Git (paquete Alpine) | `2.54.1-r0` | `GPL-2.0-only` |
| iproute2 (paquetes Alpine) | `7.0.0-r0` | `GPL-2.0-or-later` |
| FastAPI y dependencias Python | versiones exactas en `requirements.txt`, artefactos fijados por SHA-256 en `requirements.lock` | MIT, BSD, Apache-2.0, MIT-0 y PSF-2.0 según metadatos de cada wheel |
| React, Mermaid y dependencias web | versiones exactas en `web/package-lock.json` | inventario y textos exactos en `NPM_THIRD_PARTY_LICENSES.txt` |
| Alpine Linux y paquetes base | inventario exacto en `/lib/apk/db/installed` dentro de la imagen | licencias declaradas por cada APK |

Fuentes y recetas de empaquetado de los dos programas GPL usados directamente por RTFM:

- Git 2.54.1: <https://github.com/git/git/tree/v2.54.1>
- receta Alpine exacta de Git (commit `e1bb2d7fd69b2bbed321077da3085b8195abef69`):
  <https://gitlab.alpinelinux.org/alpine/aports/-/tree/e1bb2d7fd69b2bbed321077da3085b8195abef69/main/git>
- iproute2 7.0.0: <https://github.com/iproute2/iproute2/tree/v7.0.0>
- receta Alpine exacta de iproute2 (commit `3ee752ad0c8445c8105177cd5cebdd730789bcd8`):
  <https://gitlab.alpinelinux.org/alpine/aports/-/tree/3ee752ad0c8445c8105177cd5cebdd730789bcd8/main/iproute2>

Los enlaces facilitan la inspección, pero no reemplazan el artefacto de fuentes que debe
acompañar a cada release pública. Los avisos, autorías y condiciones de cada componente
siguen perteneciendo a sus respectivos titulares.

## Correcciones de seguridad de las bibliotecas

OpenSSL 3.5.9 incorpora los cinco parches oficiales publicados el 10 de noviembre de 2026. Los parches, sus huellas y la licencia Apache-2.0 se conservan en /usr/share/licenses/security-runtime dentro de la imagen. Expat 2.10.0 procede de Alpine y Python utiliza esa biblioteca del sistema.

cryptography 50.0.2 se compila desde su fuente verificada y enlaza con el OpenSSL corregido del sistema; no incluye una segunda copia estática. Su licencia original y sus metadatos se conservan.
