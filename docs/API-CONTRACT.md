# Contrato API

Referencia de la API de RTFM 0.16.5, contrastada con `app/api/routes/*.py`. La dirección
`rtfm.example.com` es un ejemplo.

## Convenciones

- Las rutas de producto cuelgan de `/api/v1`; JSON UTF-8 y fechas ISO-8601 en UTC.
- Identificadores opacos y estables.
- Cada respuesta lleva `X-Request-ID`. Si la petición trae uno (hasta 100 caracteres), se
  reutiliza.
- Las respuestas de `/api/` llevan `Cache-Control: no-store`. Todas llevan CSP,
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: same-origin` y `Permissions-Policy`. Con HTTPS y cookie Secure se añade
  `Strict-Transport-Security: max-age=31536000; includeSubDomains`.
- Errores:

  ```json
  {"error": {"code": "…", "message": "…", "details": null, "request_id": "…"}}
  ```

  Los errores de validación usan `VALIDATION_ERROR` (422). En `/api/v1/custody/` no se
  devuelve el detalle de la validación.
- Un recurso de una biblioteca restringida a la que la identidad no tiene acceso responde
  `404`, como si no existiera.
- Toda escritura exige que el nodo sea activo. En un pasivo o en un nodo sin rol verificado
  responde `409` «Este nodo es pasivo; utiliza la IP flotante para escribir». Escribe
  siempre por la IP flotante o la URL pública.

## Autenticación

### Sesión web

`POST /api/v1/auth/session` con `{"actor": "<usuario>", "credential": "<contraseña>",
"otp": null}`. Si la cuenta tiene 2FA, la primera respuesta es `401` con código
`TWO_FACTOR_REQUIRED` y hay que repetir con `otp` (código TOTP de 6 dígitos o un código de
recuperación).

La respuesta crea la cookie `rtfm_session` (`HttpOnly`, `SameSite=Strict`, duración de
sesión de 12 h por defecto) y devuelve `csrf_token`. Las escrituras con sesión deben
enviar ese valor en `X-CSRF-Token`; si falta o no coincide, responden `403`. Con cookie
Secure, el navegador solo la guarda por HTTPS.

Los intentos fallidos se limitan por usuario y origen (5 en 300 s por defecto). Al
superarlo, la respuesta es `429` `LOGIN_RATE_LIMITED` con `Retry-After`. Cambiar la
contraseña o activar o desactivar 2FA invalida las demás sesiones de la cuenta.

### Tokens de aplicación

```http
Authorization: Bearer rtfm_…
```

- El token se muestra una sola vez al crearlo. RTFM guarda solo su HMAC y su prefijo.
- La auditoría identifica la aplicación como `api:<nombre>`. En el nodo activo, cada
  petición queda registrada (`api.request`) y actualiza el último uso.
- Los tokens antiguos con prefijo `bdapi_` siguen funcionando hasta que se roten.
- Con un token no se usa CSRF.

Para no dejar el token en la lista de procesos, pásalo a `curl` por la entrada estándar:

```bash
printf 'Authorization: Bearer %s\n' "$(cat "$RTFM_TOKEN_FILE")" \
  | curl -sS -H @- https://rtfm.example.com/api/v1/status
```

### Credencial heredada `APP_TOKEN`

Solo en instalaciones antiguas que la definen. Se usa como Bearer junto con la cabecera
`X-Actor` (obligatoria) y actúa con control total como `api:<X-Actor>`. No puede usar
Material, el catálogo de Material ni la gestión de tokens, que exigen una identidad API
individual.

## Permisos

| Rol | Puede |
|---|---|
| `reader` | Leer, buscar, etiquetas, estado y Cerebro |
| `operator` | Lo anterior, más crear, editar, mover, archivar y desarchivar; crear bibliotecas y categorías |
| `full_control` | Lo anterior, más enviar a la papelera, restaurar, eliminar bibliotecas y categorías vacías y sincronizar. En personas, administrar accesos; en aplicaciones, gestionar tokens y crear, cambiar, eliminar y conceder Material |

El rol global es un techo. En una biblioteca abierta se aplica el rol global; en una
restringida, la persona o aplicación necesita una concesión y su rol efectivo es el menor
de los dos. Las personas con control total conservan acceso a todas las bibliotecas como
vía de recuperación; las aplicaciones no.

Abreviaturas de las tablas:

| Abreviatura | Significado |
|---|---|
| Público | Sin autenticación |
| Identidad | Cualquier sesión o token válido; el resultado se filtra por permisos |
| Operador / CT | Rol mínimo `operator` / `full_control`, global y en la biblioteca afectada |
| Persona CT | Persona con sesión y control total |
| CT (persona o app) | Persona con control total o aplicación con control total y token individual |
| + confirmación | El cuerpo incluye `current_password` y, si la persona tiene 2FA, `otp` |
| Material | Ver «Material» más abajo |
| Réplica | Cabecera `X-Replication-Token` |

Todas las filas con método distinto de `GET` exigen además nodo activo y, con sesión,
`X-CSRF-Token`, salvo las indicadas como públicas o de réplica.

## Sistema y estado

| Método | Ruta | Permiso | Para qué |
|---|---|---|---|
| GET | `/api/health` y `/api/v1/health` | Público | `status` (`ok`, `degraded`, `unknown` con HTTP 503, `setup_required`), `role`, `version`, `floating_ip_connector`. La usa Keepalived |
| GET | `/api/version` y `/api/v1/version` | Público | `{"version": "0.16.5"}` |
| GET | `/api/v1/public-status` y `/api/status` | Público | Nodo, rol, motivo, `active_url`, estado y error del conector de IP flotante, intervalo de sincronización, versión, `setup_required` |
| GET | `/api/v1/setup` | Público | `{"required": …, "version": …}` |
| POST | `/api/v1/setup` | Público, solo en el primer arranque | Asistente inicial. Rechaza un `Origin` distinto (`403 SETUP_ORIGIN_REJECTED`) y una instancia ya configurada (`409 SETUP_REJECTED`) |
| GET | `/api/v1/status` | Identidad | Rol, IP flotante, conector, réplica por par, reloj, documentos visibles, Git y versión |
| GET | `/api/v1/dashboard` | Identidad | Recuentos, documentos recientes y, para Persona CT, actividad reciente |
| GET | `/api/v1/configuration` | Persona CT | Configuración del nodo, sin secretos (`keepalived_api_key_configured`) |
| PUT | `/api/v1/configuration` | Persona CT | Valida, guarda en `/data/.rtfm` y reinicia el servicio. Clave de Keepalived vacía: se conserva la guardada |
| POST | `/api/v1/sync` | CT (persona o app) | Sincronización inmediata del activo con sus pares |

`/api/status` devuelve el mismo subconjunto mínimo que `/api/v1/public-status`; la
topología completa no es pública. `GET /api/v1/status` incluye `floating_ip`,
`floating_url` y `floating_ip_connector` (estado, origen, servicio, reclamación y último
intento) sin exponer `KEEPALIVED_API_KEY`. Desde 0.16.4, el estado de cada par incluye el
motivo del último fallo y nunca el paquete devuelto por un par.

## Sesión y perfil

| Método | Ruta | Permiso | Para qué |
|---|---|---|---|
| POST | `/api/v1/auth/session` | Público | Iniciar sesión |
| GET | `/api/v1/auth/session` | Identidad | Sesión actual, rol y `csrf_token` |
| DELETE | `/api/v1/auth/session` | Identidad | Cerrar sesión |
| GET | `/api/v1/profile` | Identidad | Perfil y política de contraseña |
| PATCH | `/api/v1/profile` | Sesión personal | Cambiar nombre visible o usuario (el usuario pide `current_password`) |
| POST | `/api/v1/profile/password` | Sesión personal | Cambiar contraseña (`current_password`, `new_password`, `otp`) |
| POST | `/api/v1/profile/2fa/setup` | Sesión personal | Iniciar el alta TOTP (QR y clave manual) |
| DELETE | `/api/v1/profile/2fa/setup` | Sesión personal | Descartar un alta pendiente |
| POST | `/api/v1/profile/2fa/enable` | Sesión personal | Verificar el código y emitir diez códigos de recuperación |
| POST | `/api/v1/profile/2fa/disable` | Sesión personal | Desactivar 2FA con contraseña y código |
| POST | `/api/v1/profile/2fa/recovery-codes` | Sesión personal | Anular y regenerar los códigos de recuperación |
| GET | `/api/v1/favorites` | Identidad | Favoritos de la persona |
| PUT | `/api/v1/favorites/{document_id}` | Sesión personal | Marcar favorito |
| DELETE | `/api/v1/favorites/{document_id}` | Sesión personal | Quitar favorito |

## Bibliotecas y categorías

| Método | Ruta | Permiso | Para qué |
|---|---|---|---|
| GET | `/api/v1/libraries` | Identidad | Bibliotecas visibles, con `access_mode` y `effective_role` |
| POST | `/api/v1/libraries` | Operador | Crear biblioteca |
| GET | `/api/v1/libraries/{id}` | Identidad | Leer biblioteca |
| PATCH | `/api/v1/libraries/{id}` | Operador | Nombre, descripción, icono, color, posición y `category_sort` (`manual` o `alphabetical`) |
| DELETE | `/api/v1/libraries/{id}` | CT | Eliminar una biblioteca sin categorías ni documentos vivos |
| GET | `/api/v1/libraries/{id}/tree` | Identidad | Árbol completo de categorías y documentos |
| GET | `/api/v1/libraries/{id}/permissions` | Persona CT | Política de acceso y concesiones |
| PUT | `/api/v1/libraries/{id}/permissions` | Persona CT + confirmación | Reemplazar la política: `mode` (`open`, `restricted`) y `grants` (`subject_type` `user` o `api_client`, `subject_id`, `role`) |
| POST | `/api/v1/libraries/{id}/categories` | Operador | Crear categoría en cualquier nivel (`parent_id`) |
| PUT | `/api/v1/libraries/{id}/categories/order` | Operador | Guardar el orden manual de un nivel: `parent_id` y la lista completa `category_ids` |
| PATCH | `/api/v1/categories/{id}` | Operador | Renombrar, describir, mover o reordenar |
| DELETE | `/api/v1/categories/{id}` | CT | Eliminar una categoría vacía |

El orden alfabético se aplica a todos los niveles sin destruir las posiciones manuales. El
orden manual se envía como la lista completa de identificadores hermanos, para evitar
posiciones duplicadas o árboles parciales.

## Documentos

| Método | Ruta | Permiso | Para qué |
|---|---|---|---|
| GET | `/api/v1/documents` | Identidad | Listar. Filtros: `library_id`, `category_id`, `status` (`active`, `archived`, `deleted`), `include_deleted`, `query` |
| POST | `/api/v1/documents` | Operador en la biblioteca | Crear: `library_id`, `category_id`, `title`, `summary`, `content`, `tags` |
| GET | `/api/v1/documents/{id}` | Identidad | Leer contenido y metadatos |
| PATCH | `/api/v1/documents/{id}` | Operador | Editar `title`, `summary`, `content` o `tags` |
| POST | `/api/v1/documents/{id}/move` | Operador en origen y destino | Cambiar biblioteca, categoría y posición |
| POST | `/api/v1/documents/{id}/archive` | Operador | Archivar (no va al vault) |
| POST | `/api/v1/documents/{id}/unarchive` | Operador | Devolver a vigente |
| DELETE | `/api/v1/documents/{id}` | CT | Enviar a la papelera: copia en el vault y tombstone |
| POST | `/api/v1/documents/{id}/restore` | CT | Restaurar desde el vault |
| GET | `/api/v1/documents/{id}/images` | Identidad | Listar imágenes del documento |
| POST | `/api/v1/documents/{id}/images` | Operador | Subir imagen: `filename`, `media_type`, `data` en Base64. PNG, JPEG, WebP o GIF (se comprueba la firma), hasta `MAX_IMAGE_SIZE_MB` (10 MB por defecto) |
| GET | `/api/v1/documents/{id}/images/{image_id}` | Identidad | Servir la imagen autenticada |
| GET | `/api/v1/documents/meta/tags/all` | Identidad | Etiquetas en uso |

`query` busca, sin distinguir mayúsculas, en el título, el resumen y las etiquetas. No
busca en el contenido.

### Manuales

Un manual es un documento con la etiqueta exacta `manual`. Cada encabezado de nivel 2 abre
una página; si no hay, se usa la primera lista numerada con al menos dos elementos. Para
listarlos, pide `GET /api/v1/documents?status=active&query=manual` y quédate con los que
tienen esa etiqueta. El progreso de cada paso se guarda en el navegador, no en la API.

## Cerebro

| Método | Ruta | Permiso | Para qué |
|---|---|---|---|
| GET | `/api/v1/cerebro` | Identidad | Grafo de documentos activos legibles, enlaces entre ellos y material citado |

La respuesta tiene `libraries`, `documents` (título, biblioteca, etiquetas y fecha, nunca
el contenido), `links` (`source`, `target`) y `material`. Los enlaces se leen del Markdown
de cada documento: `/documents/{id}` y `/custody/{proyecto}/{entrada}`. Un enlace a algo
que la identidad no puede leer se omite, sin delatar que existe. `material` es `null`
cuando la identidad no puede usar Material (persona sin control total, petición sin HTTPS
o almacén sin clave); si puede, lista solo el nombre de las entradas que puede usar.

## Usuarios y aplicaciones

| Método | Ruta | Permiso | Para qué |
|---|---|---|---|
| GET | `/api/v1/users` | Persona CT | Listar personas |
| POST | `/api/v1/users` | Persona CT + confirmación | Crear persona (`username`, `display_name`, `password`, `role`) |
| PATCH | `/api/v1/users/{id}` | Persona CT + confirmación | Cambiar usuario, nombre, rol o estado. La última persona activa con control total no se puede degradar ni desactivar |
| POST | `/api/v1/users/{id}/reset-password` | Persona CT + confirmación | Fijar una contraseña que la persona debe cambiar al entrar |
| GET | `/api/v1/users/api-clients` | CT (persona o app) | Listar aplicaciones: prefijo, estado, rol, caducidad, último uso y fin de la gracia del token anterior |
| POST | `/api/v1/users/api-clients` | Persona CT + confirmación | Crear aplicación (`name`, `description`, `role`, `expires_at`). Devuelve `token` una sola vez |
| PATCH | `/api/v1/users/api-clients/{id}` | CT (persona o app) | Persona, con confirmación: nombre, descripción, rol, estado, caducidad y `material_entry`. Aplicación: solo `{"status": "disabled"}` |
| POST | `/api/v1/users/api-clients/{id}/rotate` | CT (persona o app) | Emitir token nuevo; el anterior vale 30 minutos más |
| POST | `/api/v1/users/api-clients/{id}/revoke` | Persona CT + confirmación | Revocar el token |
| DELETE | `/api/v1/users/api-clients/{id}` | CT (persona o app) | Eliminar la aplicación; su token deja de funcionar al momento |

Un token API nunca puede administrar personas, aunque tenga control total.

### Rotación de tokens

- Rotar mantiene válido el token anterior 30 minutos (`previous_valid_until`).
- El token nuevo se guarda cifrado en Material, en la entrada vinculada a la aplicación
  (`material_entry`) o, si no hay, en una nueva «RTFM — token API de <nombre>». Solo la
  aplicación afectada recibe permiso de uso, y la nota de la entrada indica quién rotó,
  cuándo y hasta cuándo vale el anterior.
- La respuesta incluye `material` (`scope_id`, `entry_id`, `name`, `created`),
  `previous_valid_until` y `message`. Solo si rota una persona incluye también `token`.
  Una aplicación que rota otra nunca ve el valor.
- Una aplicación no puede crear aplicaciones, cambiar nombres o roles ni reactivar un
  acceso que no está activo.
- Deshabilitar, revocar o eliminar anulan también el token anterior en gracia.
- Las personas reconfirman contraseña y 2FA al rotar, deshabilitar o eliminar; las
  aplicaciones actúan con su propio token.

## Material (credenciales y certificados)

Condiciones para cualquier ruta de `/api/v1/custody`:

- La petición llega por HTTPS. Detrás de un proxy, este debe estar en
  `FORWARDED_ALLOW_IPS` para que RTFM vea el esquema original.
- Persona: control total y la instalación con cookie Secure.
- Aplicación: token individual. Solo ve los proyectos en los que es elegible y las
  entradas en las que tiene permiso de uso.
- La instalación tiene clave maestra (`RTFM_CUSTODY_KEY_FILE`). Sin ella responde `503`
  «El almacén cifrado no está configurado».

Los valores (`value`, `private_key`) viajan en Base64 y ocupan como máximo 256 KiB
descodificados. Tipos (`kind`): `password`, `token`, `ssh`, `file`, `certificate`.

| Método | Ruta | Permiso | Para qué |
|---|---|---|---|
| GET | `/api/v1/custody/projects` | Material | Proyectos visibles; las personas reciben además los clientes API activos |
| POST | `/api/v1/custody/projects` | CT (persona o app) | Crear proyecto (`name`, `api_clients`) |
| PUT | `/api/v1/custody/projects/{id}` | CT (persona o app) | Renombrar o cambiar las aplicaciones elegibles |
| GET | `/api/v1/custody/entries` | Material | Entradas visibles de todos los proyectos. Filtros `kind` e `include_archived` |
| POST | `/api/v1/custody/entries` | CT (persona o app) | Crear una entrada en el catálogo general |
| GET | `/api/v1/custody/catalog` | CT (persona o app) | Nombres y permisos de uso de todo el material, sin valores ni notas |
| POST | `/api/v1/custody/{proyecto}/{entrada}/grants` | CT (persona o app) | Conceder uso: `{"client_id": "…", "private_key": false}` |
| DELETE | `/api/v1/custody/{proyecto}/{entrada}/grants/{cliente}` | CT (persona o app) | Retirar el permiso de uso |
| GET | `/api/v1/custody/{proyecto}` | Material | Entradas del proyecto |
| POST | `/api/v1/custody/{proyecto}` | CT (persona o app) | Crear entrada en el proyecto |
| GET | `/api/v1/custody/{proyecto}/clients` | Persona CT | Aplicaciones elegibles del proyecto |
| GET | `/api/v1/custody/{proyecto}/{entrada}` | Material | Metadatos; con `include_notes` (por defecto `true`), notas, `username` y `url` |
| GET | `/api/v1/custody/{proyecto}/{entrada}/clients` | Persona CT | Aplicaciones que pueden recibir permiso en esa entrada |
| PUT | `/api/v1/custody/{proyecto}/{entrada}` | CT (persona o app) | Reescribir la entrada completa, valor incluido |
| PATCH | `/api/v1/custody/{proyecto}/{entrada}/details` | CT (persona o app) | Nombre, servicios, nombre de archivo, usuario, URL, notas y estado en el catálogo |
| PUT | `/api/v1/custody/{proyecto}/{entrada}/value` | CT (persona o app) | Cambiar el valor (y la clave privada de un certificado) |
| PUT, PATCH | `/api/v1/custody/{proyecto}/{entrada}/access` | CT (persona o app) | Fijar `api_clients` y `api_private_key_clients` |
| POST | `/api/v1/custody/{proyecto}/{entrada}/use` | Material, nodo activo | Devolver el valor como `application/octet-stream`. `part`: `value`, `private_key`, `username`, `url`; `representation`: `original` o `usable` |
| DELETE | `/api/v1/custody/{proyecto}/{entrada}` | CT (persona o app) | Eliminar la entrada (tombstone) |

Cada uso queda auditado (`custody.use` o `custody.use_denied`) con identidad, entrada y
parte. La clave privada de un certificado exige, para una aplicación, el permiso
específico (`api_private_key_clients`).

Desde 0.16.5, una aplicación con control total puede crear, modificar y eliminar entradas y
proyectos en cualquier proyecto. Al crear una entrada o un proyecto recibe permiso de uso
sobre él. Rotar con `PUT /api/v1/custody/{proyecto}/{entrada}` sin indicar `api_clients`
conserva los permisos de uso que tenía. El material antiguo ligado a una biblioteca (0.5.0)
conserva los permisos de esa biblioteca y solo lo cambian las personas: una aplicación
recibe `409`.

El cliente de línea de órdenes `scripts/rtfm-custody.py` usa estas rutas (ver
[Credenciales y certificados](CUSTODY.md)).

## Registros

| Método | Ruta | Permiso | Para qué |
|---|---|---|---|
| GET | `/api/v1/logs` | Persona CT | Página de auditoría. Parámetros: `limit` (1–200, 50 por defecto), `cursor`, `from`, `to`, `level`, `actor`, `node`, `action`, `source`, `result` |
| GET | `/api/v1/logs/export` | Persona CT | Descarga completa: `range` (`24h`, `7d`, `30d`, `365d`, `all`), `format` (`jsonl`, `csv`) y los mismos filtros |

La exportación recorre todos los cursores; no se limita a la primera página visible.

## Réplica entre nodos

| Método | Ruta | Permiso | Para qué |
|---|---|---|---|
| POST | `/api/internal/receive` y `/api/v1/internal/receive` | Réplica | Recibir el paquete del activo |
| GET | `/api/internal/status` y `/api/v1/internal/status` | Réplica | Estado del nodo para otro nodo |

El contrato está en [Contrato de replicación](REPLICATION-CONTRACT.md). No uses estas
rutas para integraciones.

## Evolución pendiente

La API incorporará `Idempotency-Key`, grupos de permisos, referencias, fragmentos,
adjuntos, búsqueda de contenido completo y réplica incremental.
