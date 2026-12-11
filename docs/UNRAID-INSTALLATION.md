# Instalación de RTFM 0.16.5 en Unraid

Los nombres de nodo `atlas`, `boreas` y `cirro`, el dominio `example.com` y las direcciones
`192.0.2.x` son ejemplos. Los comandos se ejecutan como `root` en el terminal de cada
servidor Unraid.

## Antes de empezar

Una instalación nueva necesita un solo contenedor y un solo directorio persistente por
servidor. No crees ficheros de secretos ni contenedores de control: la configuración
funcional se hace en la WebUI y se guarda en `/data/.rtfm`.

Para alta disponibilidad necesitas además el panel de Keepalived instalado, con su primer
nodo (el coordinador o escritor) accesible desde todos los servidores. Para HTTPS, un proxy
inverso que termine TLS y un nombre DNS.

```bash
uname -m
docker version --format '{{.Server.Version}}'
ss -ltn | awk '$4 ~ /:7400$/'
```

`uname -m` debe devolver `x86_64` (no hay imagen publicada para ARM) y `ss` no debe imprimir nada: RTFM usa red
`host` y abre el puerto directamente en el servidor.

## Preparar el directorio de datos

La imagen ejecuta RTFM como UID/GID `10001:10001` y necesita escribir en su directorio de
datos.

```bash
DATA=/mnt/user/appdata/rtfm/data
mkdir -p "$DATA"
chown 10001:10001 "$DATA"
chmod 700 "$DATA"
stat -c '%u:%g %a %n' "$DATA"
```

Si el directorio ya contiene datos de una versión anterior, no sigas con una instalación
nueva: ve a «Actualizar una instalación anterior».

## Crear el contenedor

1. Instala la plantilla `unraid/my-RTFM.xml` en las plantillas de usuario de Unraid
   (`/boot/config/plugins/dockerMan/templates-user/`).
2. En **Docker → Add Container**, elige la plantilla **RTFM**.
3. Revisa **Puerto de la aplicación** (`7400`) y **Datos de RTFM** (por defecto
   `/mnt/user/appdata/rtfm/data`).
4. No añadas variables de secretos ni otros montajes.
5. Pulsa **Apply** y abre la WebUI desde el icono del contenedor.

La plantilla tiene exactamente dos campos: el puerto (`PORT`) y la ruta de datos
(`/data`). Usa red `host`, rootfs de solo lectura, un `tmpfs` en `/tmp` sin ejecución,
elimina todas las capacidades, fija `no-new-privileges`, limita los procesos y reinicia el
contenedor salvo parada manual. La ruta de datos es el único mount.

```bash
docker inspect RTFM --format '{{.Config.User}} | rootfs ro={{.HostConfig.ReadonlyRootfs}} | red={{.HostConfig.NetworkMode}}'
docker inspect RTFM --format '{{range .Mounts}}{{println .Destination .RW}}{{end}}'
curl -s http://127.0.0.1:7400/api/health; echo
```

Debe verse `10001:10001 | rootfs ro=true | red=host`, una sola línea `/data true` y
`"status":"setup_required"`.

> Mientras el estado sea `setup_required`, cualquiera que llegue al puerto puede completar
> el asistente. Complétalo justo después de crear el contenedor.

## Completar el asistente

### Un único servidor

1. En **Instancia**, escribe el **Nombre del nodo** y elige **Activo fijo · un solo
   nodo**. Elige **Esquema público** HTTP si todavía no hay proxy, o HTTPS si ya lo tienes.
   En **Proxies de confianza** deja `127.0.0.1` o indica la IP del proxy.
2. Deja vacías las secciones **Keepalived** y **Réplica entre nodos RTFM**.
3. Revisa **Políticas**: retención del vault 90 días, sincronización 300 s, imagen máxima
   10 MB, sesión 12 h, 5 intentos de acceso en 300 s, contraseña mínima de 12 caracteres y
   nombre 2FA `RTFM`.
4. En **Historial Git**, deja marcada **Mantener la proyección Git local**.
5. Deja vacío el código de incorporación y crea la cuenta propietaria con una contraseña
   única.
6. Pulsa **Guardar y arrancar RTFM** y espera al reinicio interno del servicio.
7. Inicia sesión y activa 2FA en **Mi perfil**.

`/api/health` debe devolver `"status":"ok"` y `"role":"active"`.

### Primer nodo de un clúster

En el panel de Keepalived, crea una clave API para RTFM con el permiso `claims:write`. La
clave empieza por `fip_` y solo se muestra al crearla.

En el primer servidor (`atlas`):

1. **Instancia**: su nombre y el modo **Automático · IP flotante**.
2. **Keepalived**: en **Dirección del Keepalived coordinador**, la URL base del primer nodo
   de Keepalived con protocolo y puerto, por ejemplo `http://192.0.2.10:6060`. No añadas
   `/api/claims` y no uses la IP flotante que RTFM va a solicitar. En **Clave API para
   RTFM**, la clave `fip_…`. Marca **Permitir HTTP dentro de la red privada** solo si la
   dirección empieza por `http://` y el tráfico va por una LAN o VPN de confianza; sin esa
   marca, RTFM solo acepta HTTP hacia loopback. RTFM genera el identificador de reclamación
   y añade su propio puerto y `/api/health`; esos valores solo se muestran en **Ajustes
   avanzados**.
3. **Réplica entre nodos RTFM**: en **Otros nodos RTFM**, uno por línea, los demás nodos
   con su dirección directa, nunca la IP flotante:

   ```text
   boreas | http://192.0.2.21:7400
   cirro | http://192.0.2.22:7400
   ```

   Usa HTTPS entre nodos siempre que puedas. Con `http://`, marca **Permitir réplica HTTP
   dentro de la red privada**. Con una autoridad privada, pega su PEM en el certificado
   avanzado de la réplica.
4. **Políticas** e **Historial Git** como en un servidor único.
5. Deja vacío el código de incorporación, crea la cuenta propietaria y pulsa **Guardar y
   arrancar RTFM**.
6. Pulsa **Copiar código de incorporación** y guárdalo como una credencial mientras
   incorporas los demás nodos.

El asistente no admite **Activo fijo** con otros nodos declarados: «Un clúster no puede
fijar varios nodos como activos; usa auto».

### Cada nodo adicional

1. Prepara el directorio y crea el contenedor como en el primer nodo.
2. **Instancia**: su propio nombre, modo **Automático · IP flotante** y los mismos
   esquema público y proxies de confianza que el primer nodo.
3. **Keepalived**: la misma dirección del coordinador y una clave `fip_…` con
   `claims:write`. El código de incorporación no incluye esta clave.
4. **Otros nodos RTFM**: los demás nodos vistos desde este servidor.
5. Pega el código de incorporación. Desaparecen los campos de la cuenta propietaria: las
   cuentas, permisos y documentos llegan por réplica desde el nodo activo.
6. Pulsa **Guardar y arrancar RTFM**.

El código alinea el secreto de sesión, el token de réplica, el servicio de Keepalived y el
identificador de reclamación. Trátalo como una credencial y borra sus copias cuando
termines.

En la WebUI del nodo activo, abre **Clúster** y pulsa **Sincronizar réplicas**. Un nodo
debe devolver `"role":"active"` en `/api/health` y los demás `"role":"passive"`, todos con
`"floating_ip_connector":"ok"` y la misma versión. La WebUI de un pasivo muestra que el
nodo está en espera y ofrece abrir el nodo activo.

## Cambiar la configuración posteriormente

Una cuenta personal con control total puede abrir **Configuración del sistema** y
modificar la identidad del nodo, publicación, Keepalived, pares, políticas y Git. RTFM
valida el formulario completo, lo guarda en `/data/.rtfm/config.json` y reinicia el
proceso dentro del mismo contenedor. El puerto y el bind mount siguen perteneciendo a la
plantilla porque deben existir antes de que la WebUI pueda abrirse.

La configuración es de cada nodo y solo se puede cambiar mientras ese nodo es el activo
(`PUT /api/v1/configuration` exige nodo activo). Para reconfigurar un pasivo, haz que tome
la IP flotante, aplica el cambio y devuelve la IP. En un clúster, elige ya en el asistente
de cada nodo los valores de HTTPS.

Un token de Keepalived vacío conserva el ya guardado. Para desactivar la integración,
vacía también su URL; RTFM retirará entonces esa credencial local.

## HTTPS y proxy inverso

RTFM escucha HTTP en el puerto `7400`. Para HTTPS, un proxy inverso termina TLS, reenvía a
la IP flotante (o al único servidor) y sobrescribe `X-Forwarded-For` y `X-Forwarded-Proto`.

1. **Esquema público**: HTTPS.
2. **Proxies de confianza**: solo las IPs o redes desde las que el proxy conecta realmente.
   RTFM rechaza `*`.
3. **URL pública flotante**: la dirección HTTPS, por ejemplo `https://rtfm.example.com`.
4. Marca **Cookie de sesión Secure**. RTFM la rechaza si el esquema no es HTTPS.

Con la cookie Secure activa, el acceso por HTTP deja de funcionar porque el navegador
descarta la cookie; la pantalla de acceso lo avisa y ofrece la dirección segura. Si
empleas una CA privada para Keepalived o la réplica, pega su PEM en el asistente; RTFM lo
valida y lo guarda en el volumen.

```bash
curl -sS -D - -o /dev/null https://rtfm.example.com/api/health | grep -i '^strict-transport-security'
```

## Activar Material

Material necesita HTTPS con cookie Secure y una clave maestra de 32 bytes en Base64, la
misma en todos los nodos. La clave no viaja por la réplica y no se guarda en `/data`.

```bash
CLAVE=/ruta/privada/rtfm-custody/custody-master
install -d -m 0700 "$(dirname "$CLAVE")"
( umask 077; openssl rand -base64 32 > "$CLAVE" )
chown 10001:10001 "$CLAVE"
chmod 0400 "$CLAVE"
```

Copia el mismo fichero a los demás nodos por un canal cifrado. En cada nodo (pasivos
primero, activo al final), en **Docker → RTFM → Edit**:

1. añade un **Path**: Container Path `/run/secrets/rtfm-custody-key`, Host Path la ruta de
   la clave, Access Mode **Read Only**;
2. añade una **Variable**: `RTFM_CUSTODY_KEY_FILE=/run/secrets/rtfm-custody-key`;
3. no definas también `RTFM_CUSTODY_KEY` y pulsa **Apply**.

Los requisitos del fichero y el uso de Material están en la
[guía de custodia](CUSTODY.md).

## Comprobaciones

```bash
docker inspect RTFM --format '{{.Config.Image}} {{.Config.User}} {{.HostConfig.ReadonlyRootfs}}'
docker inspect RTFM --format '{{range .Mounts}}{{println .Destination .RW}}{{end}}'
docker inspect RTFM --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | grep -E '^(APP_TOKEN|SESSION_SECRET|REPLICATION_TOKEN|KEEPALIVED_API_KEY|RTFM_CUSTODY_KEY)='
```

Debe verse el usuario `10001:10001`, rootfs `true`, un único mount `/data` con escritura
(más la clave de Material en solo lectura si la has activado) y ninguna coincidencia en el
último comando. Los secretos generados (`session-secret`, `replication-token` y, con
Keepalived, `keepalived-api-key`) están en `/data/.rtfm/secrets` con modo `0600` y no
aparecen en `docker inspect`.

Comprueba también:

- `/api/health` con `"status":"ok"` y la versión `0.16.5`;
- acceso y 2FA;
- creación, edición, archivado, envío a la papelera y restauración de un documento;
- exportación a PDF desde la vista de lectura, con imágenes y diagramas;
- estado de la reclamación de Keepalived;
- réplica correcta en **Clúster** y rechazo de escrituras en el nodo pasivo;
- copia y restauración del volumen completo.

## Actualizar una instalación anterior

La actualización conserva el volumen `/data`, las cuentas, los documentos y la
configuración.

1. Haz una copia del volumen de cada nodo (ver «Copia y recuperación»).
2. Guarda la imagen actual en un registro propio para poder volver a ella:

   ```bash
   ACTUAL="$(docker inspect RTFM --format '{{.Image}}')"
   docker tag "$ACTUAL" registry.example.com:5000/rtfm:<versión actual>
   docker push registry.example.com:5000/rtfm:<versión actual>
   ```

3. Actualiza primero los pasivos, uno a uno, y comprueba cada uno. Actualiza el activo al
   final. Mientras se reinicia, la IP flotante puede pasar a un pasivo; desde 0.16.3, los
   cambios escritos en ese intervalo vuelven al activo en la siguiente sincronización.
4. En **Clúster**, pulsa **Sincronizar réplicas**.
5. Retira la imagen anterior del Docker local; queda en el registro.

El lanzador detecta las variables y rutas `*_FILE` históricas (`APP_TOKEN`,
`SESSION_SECRET`, `REPLICATION_TOKEN`, `KEEPALIVED_API_KEY`) y conserva ese modo sin abrir
el asistente. No borres los secretos externos ni sus mounts durante la misma operación en
la que cambias la imagen. Primero actualiza y verifica el comportamiento existente; migra
al asistente persistido en una intervención separada.

Para cambiar desde “Base Documental” a `RTFM`, detén el contenedor antiguo, reutiliza
exactamente su mount de datos y valida el contenido antes de retirar su definición. Dos
contenedores nunca deben escribir a la vez en ese volumen.

Si el volumen antiguo no pertenece al UID/GID 10001, usa `scripts/migrate-data-uid.sh`. El
script exige parada completa, crea backup y estado de rollback, rechaza symlinks, hardlinks
y mounts ambiguos y no reinicia el servicio por su cuenta.

## Copia y recuperación

Parar los contenedores es la única forma de que no se escriba nada en `/data`: un pasivo
sigue registrando, por ejemplo, los accesos en la auditoría. Detén primero los pasivos y el
activo el último, para que Keepalived no mueva la IP a un nodo sano que siga escribiendo.
Copia todo `/data` de cada nodo conservando propietarios numéricos, especialmente `.rtfm`,
`auth`, `custody`, `vault`, `state.json` y `git`. Sin `.rtfm`, la copia no recupera las
cuentas ni los clientes API. Guarda aparte la clave de Material, con un acceso distinto.
Arranca después el que era activo y, por último, los pasivos.

Restaura en una ruta nueva, conserva propietarios y prueba un único nodo antes de
reincorporar los demás. Cada nodo recibe su propia copia, porque `.rtfm/config.json`
contiene su nombre y sus pares. Para volver atrás todo el clúster, restaura todos los nodos
desde la misma parada: si solo restauras uno con datos antiguos, los demás le devolverán
sus versiones más recientes.

No uses una carpeta vacía con el nombre nuevo suponiendo que los datos se han perdido:
localiza primero el mount que utilizaba el contenedor anterior.

## Si algo falla

| Síntoma | Qué hacer |
|---|---|
| El contenedor se reinicia en bucle | `docker logs --tail 50 RTFM`; revisa que el directorio de datos pertenezca a `10001:10001` |
| `RTFM_CUSTODY_KEY_FILE requiere modo 0400 o 0600…` o `…debe tener exactamente un enlace` | Ajusta propietario y modo de la clave; no uses enlaces |
| `Configura sólo RTFM_CUSTODY_KEY o RTFM_CUSTODY_KEY_FILE, no ambos` | Elimina `RTFM_CUSTODY_KEY` |
| `/api/health` devuelve 503 con `"role":"unknown"` | Revisa en `/api/v1/public-status` el error del conector: URL, clave `fip_`, permiso `claims:write` y la marca de HTTP |
| «La URL y el token de Keepalived deben configurarse juntos» | Rellena ambos o vacía ambos |
| El acceso funciona pero cada página vuelve a la pantalla de acceso | Cookie Secure sobre HTTP: entra por la URL HTTPS |
| Un par aparece con error en **Clúster** | Revisa que el nodo se incorporó con el código, la URL directa, la marca de HTTP y el tamaño máximo de réplica (`413`) |
| «Esta instancia de RTFM ya está configurada» | Usa **Configuración del sistema**; para empezar de cero, usa un directorio vacío |
| Material: «El almacén cifrado no está configurado» | Monta la clave y define `RTFM_CUSTODY_KEY_FILE` |
| Material no puede descifrar una entrada | Monta en todos los nodos la clave original |

Si HTTPS impide entrar, añade en **Docker → RTFM → Edit** la variable
`SESSION_COOKIE_SECURE=false`: una variable explícita prevalece sobre la configuración
guardada. Entra por HTTP, corrige la configuración y retira después la variable.
