# Credenciales y certificados (Material)

Material guarda credenciales y certificados cifrados con AES-256-GCM y permite vincularlos
a los documentos. Describe RTFM 0.16.5.

Activa el almacén en una instalación HTTPS con cookie Secure y un proxy de confianza
configurado. El proxy debe sobrescribir los encabezados de reenvío del cliente y limitar
el tamaño de las peticiones del almacén. El puerto HTTP interno no debe quedar accesible a
través de redes sin confianza. Sin HTTPS, Material responde «El material del proyecto
requiere HTTPS y cookies seguras para sesiones personales».

## Instalación

Genera 32 bytes aleatorios codificados en Base64 directamente en un archivo privado fuera
del checkout y fuera del volumen de datos:

```sh
umask 077
openssl rand -base64 32 > custody-master
chown 10001:10001 custody-master
chmod 0400 custody-master
```

Monta el archivo en modo solo lectura fuera de `/data` (por ejemplo en
`/run/secrets/rtfm-custody-key`) y define `RTFM_CUSTODY_KEY_FILE` con su ruta dentro del
contenedor. No definas también `RTFM_CUSTODY_KEY`: con las dos, RTFM no arranca. El
archivo debe ser regular, sin enlaces simbólicos ni duros, de 64 KiB como máximo y con
propietario `10001` y modo `0400` o `0600`, o propietario `root` sin escritura ni
ejecución para grupo u otros.

La plantilla Unraid conserva sus dos campos estándar. Añade el montaje y la variable a la
configuración local del contenedor al activar el almacén (ver
[Instalación en Unraid](UNRAID-INSTALLATION.md)).

Usa el mismo archivo en todas las réplicas y actualiza cada nodo antes de guardar
entradas. RTFM replica sobres AES-256-GCM y tombstones por el canal de réplica habitual; la
clave maestra no viaja con ellos. Las réplicas deben usar HTTPS. La réplica es asíncrona:
verifica la llegada de las últimas escrituras antes de un relevo planificado.

Sin clave, Material responde `503` «El almacén cifrado no está configurado». Con una clave
distinta de la usada al cifrar, responde que no puede descifrar la entrada.

## Quién puede hacer qué

| Identidad | Puede |
|---|---|
| Persona con control total | Crear, cambiar, eliminar, ver, copiar y descargar entradas; crear proyectos; conceder permisos de uso. Necesita cookie Secure |
| Aplicación con control total | Desde 0.16.5, crear, cambiar y eliminar entradas y proyectos en cualquier proyecto; ver el catálogo de nombres y permisos (nunca valores ni notas); conceder y retirar permisos de uso a cualquier aplicación activa, incluida ella misma. Usa el valor solo de las entradas en las que tiene permiso de uso |
| Aplicación con permiso de uso | Ver los metadatos de la entrada y usar su valor; la clave privada de un certificado requiere un permiso aparte |
| Persona sin control total, `APP_TOKEN` | Sin acceso a Material |

La aplicación que crea una entrada o un proyecto recibe permiso de uso sobre él. El
material antiguo ligado a una biblioteca (0.5.0) solo lo cambian las personas. Cada cambio
queda en la actividad con su autor, persona o aplicación.

## Operación

En **Credenciales** importa texto o archivos de hasta 256 KiB. En **Certificados** importa
PEM con el certificado principal primero, su cadena opcional y una clave privada PEM sin
contraseña si corresponde. RTFM comprueba que la clave corresponda al certificado principal
y muestra el estado según la ventana de validez de la cadena. Esta comprobación no valida
confianza, revocación ni firmas de la cadena.

Crea la entrada en **Credenciales** o **Certificados** y usa el campo **Servicios** para
localizarla después. Selecciona las aplicaciones autorizadas desde **Permisos de uso** en
la ficha. Para la clave privada de un certificado, activa también su permiso específico.

Abre el nombre de la entrada para ver el tipo, los servicios y las notas. Guarda el secreto
o archivo en **Valor** y escribe en **Notas** cuándo se usa y para qué. Las notas tienen los
mismos permisos que la entrada y se guardan cifradas. Puedes ver, copiar y descargar
cualquier valor de texto, incluida una clave SSH. Los archivos binarios se descargan
completos.

Al crear una **Contraseña**, escribe la que quieras guardar o abre **Generar contraseña**.
Elige la longitud, los tipos de caracteres y si quieres excluir los que se parecen. La
generación ocurre en el navegador. Las mismas opciones están disponibles al cambiar el
valor. Usa el tipo **Archivo** para importar configuraciones y otros ficheros.

Para un inicio de sesión, completa **Usuario** y **URL de inicio de sesión** junto con la
contraseña. Ambos campos son opcionales, se guardan cifrados y se pueden añadir a una
ficha existente. La URL admite HTTP y HTTPS y se abre desde la ficha.

Los tokens de las aplicaciones rotados desde **Usuarios y accesos API** o desde la API se
guardan también en Material, en la entrada vinculada a cada aplicación (ver
[Contrato API](API-CONTRACT.md)).

## Enlaces en documentos

1. Edita el procedimiento y sitúa el cursor en el paso que requiere el acceso. Si ya hay un
   texto que describe el acceso, selecciónalo.
2. Pulsa **Vincular credencial o certificado** en la barra del editor. Busca por nombre,
   tipo o servicio, selecciona la entrada y guarda el documento. El editor guarda el texto
   del enlace y los identificadores de la entrada, nunca el valor.
3. Abre el documento con una cuenta autorizada para la ficha. Para un inicio de sesión
   puedes copiar el usuario, ver o copiar la contraseña y abrir la URL junto al enlace.
   Para las demás credenciales se mantienen las acciones de ver, copiar o descargar según
   el tipo.

Cada acción consulta la ficha con sus permisos y registra el uso. El texto y el PDF del
documento conservan la referencia. El visor de contraseñas se cierra al cambiar de
pestaña, al imprimir o a los 45 segundos.

También puedes usar **Copiar enlace para documento** desde las opciones de la entrada y
pegar el Markdown. Usa un título que describa el uso, como «Token de publicación del
registro». El documento y la entrada aplican sus propios permisos en la web y la API.
Cerebro muestra el material citado solo por su nombre y solo a quien puede usarlo.

## Uso desde aplicaciones

El mismo token de cliente API acredita la documentación y Material. Configura HTTPS
también en los clientes cuyo token tenga permisos para el material. Las rutas principales
son:

- `GET /api/v1/custody/projects`: proyectos autorizados;
- `GET /api/v1/custody/{proyecto}`: entradas de un proyecto;
- `GET /api/v1/custody/{proyecto}/{entrada}`: metadatos, notas, `username` y `url`;
- `POST /api/v1/custody/{proyecto}/{entrada}/use`: el valor. Añade
  `?representation=usable` para obtener los mismos bytes que usa la interfaz; sin
  parámetro se conserva la representación original. Para recibir el usuario o la URL por
  el mismo canal auditado, usa `?part=username` o `?part=url`.

Una aplicación con control total gestiona además el material con
`GET /api/v1/custody/catalog`, `POST /api/v1/custody/{proyecto}/{entrada}/grants` con
`{"client_id": …, "private_key": false}`,
`DELETE /api/v1/custody/{proyecto}/{entrada}/grants/{cliente}` y las rutas de creación,
cambio y eliminación de entradas y proyectos. Rotar una entrada completa con
`PUT /api/v1/custody/{proyecto}/{entrada}` sin indicar `api_clients` conserva los permisos
de uso que tenía. La lista completa está en el [Contrato API](API-CONTRACT.md).

El uso del valor requiere el nodo activo y queda auditado con identidad, identificador y
parte accedida.

### Cliente de línea de órdenes

```sh
python3 scripts/rtfm-custody.py VARIABLE=rtfm-custody:PROYECTO/ENTRADA -- comando
python3 scripts/rtfm-custody.py ARCHIVO:=rtfm-custody:PROYECTO/ENTRADA -- comando
python3 scripts/rtfm-custody.py ARCHIVO:=rtfm-custody:PROYECTO/ENTRADA#private_key -- comando
python3 scripts/rtfm-custody.py --usable ARCHIVO:=rtfm-custody:PROYECTO/ENTRADA -- comando
python3 scripts/rtfm-custody.py USUARIO=rtfm-custody:PROYECTO/ENTRADA#username URL=rtfm-custody:PROYECTO/ENTRADA#url CONTRASENA=rtfm-custody:PROYECTO/ENTRADA -- comando
```

Para listar proyectos ejecuta `python3 scripts/rtfm-custody.py projects`; para listar
metadatos y referencias de un proyecto, `python3 scripts/rtfm-custody.py list PROYECTO`.

Configura `RTFM_URL` con el origen HTTPS y `RTFM_CUSTODY_TOKEN_FILE` con la ruta del token
local. También se admite `RTFM_CUSTODY_TOKEN` como variable del proceso. Usa
`RTFM_CA_FILE` si la autoridad es privada. El cliente usa TLS verificado y no sigue
redirecciones. En modo archivo usa un directorio temporal privado y borra los archivos al
finalizar normalmente. Ejecuta solo programas de confianza que no impriman los valores ni
los copien a argumentos. Un proceso que recibe el secreto puede leerlo y divulgarlo.

### MCP del almacén

El adaptador opcional usa el mismo cliente HTTPS. Instala
`scripts/requirements-custody-mcp.txt` en un entorno Python dedicado y configura tu host
MCP para lanzar `python scripts/rtfm-custody.py mcp` sobre stdio. Proporciona `RTFM_URL` y
`RTFM_CUSTODY_TOKEN_FILE` desde la configuración privada del host. Usa
`list_custody_projects` para localizar proyectos y `list_custody` para enumerar sus
entradas; su parámetro `library_id` se conserva por compatibilidad y admite el UUID del
proyecto. El cliente local acepta tanto la referencia `rtfm-custody:` como la ruta del
enlace copiado en el documento. Para usar un valor, ejecuta el cliente local con la
referencia.

## Recuperación y migración

Incluye `/data/custody` junto a los datos de cuentas y bibliotecas en las copias de RTFM.
Guarda la clave maestra en un respaldo con acceso separado. Comprueba periódicamente la
restauración aislada con la misma clave y verifica el uso de una entrada de prueba y su
tombstone. Sustituir el archivo por otra clave hace ilegibles los sobres existentes. La
rotación de la clave maestra requiere un procedimiento de recifrado que esta versión no
automatiza.

Las entradas existentes conservan sus identificadores, ámbitos y permisos. Los clientes que
usan las rutas por ámbito pueden seguir utilizándolas. En las entradas vinculadas a una
biblioteca de la versión 0.5.0 se mantienen los permisos de la biblioteca de origen. Las
entradas documentales antiguas y los sobres externos requieren migración explícita.
Importa cada valor desde su origen autorizado, prueba el uso con una identidad de alcance
limitado y cambia la referencia documental. Revisa permisos, historial Git, réplicas y
copias antiguas antes de retirar un origen. Si un valor ha estado en claro fuera del
almacén, la migración no invalida ese valor por sí sola.

## Comprobación antes de publicar

Ejecuta `python3 scripts/export-public-release.py --check-index` tras preparar el commit.
Antes de una publicación pública, ejecuta también la exportación desde un commit con el
árbol limpio. Estos controles identifican formatos conocidos y patrones de infraestructura
privada. Los datos de la instalación, las claves maestras, los certificados reales y las
copias viven fuera del checkout. Revisa también los nombres de archivos y el contenido de
cada cambio antes de publicarlo.
