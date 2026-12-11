# Arquitectura de la aplicación

Describe RTFM 0.16.5. Los nombres de nodo `atlas`, `boreas` y `cirro` y las direcciones
`192.0.2.x` son ejemplos.

## Visión general

```text
navegador y clientes API
  └── HTTPS ─ proxy inverso ─ HTTP :7400 ─ IP flotante
                                              └── atlas (activo)
                                                    ├── paquete cada 300 s ──> boreas (pasivo)
                                                    └── paquete cada 300 s ──> cirro (pasivo)
atlas, boreas y cirro ── POST /api/claims ──> Keepalived coordinador
Keepalived ── GET /api/health ──> cada nodo
```

Cada servidor ejecuta un único contenedor con su propio volumen `/data`. Solo el nodo que
tiene la IP flotante acepta escrituras. Los demás reciben el contenido por réplica y lo
sirven para consulta.

## Unidad de despliegue

RTFM se entrega como un único contenedor Linux `amd64`. El `Dockerfile` compila
las dependencias de seguridad, construye el frontend con Node, ejecuta las pruebas y
produce una imagen final de Python sin Node. La imagen usa el usuario `10001:10001` y un
`HEALTHCHECK` sobre `/api/health`.

## Componentes

| Componente | Código | Función |
|---|---|---|
| Lanzador | `app/launcher.py` | Proceso principal. Carga `/data/.rtfm/config.json`, genera en el primer arranque los secretos de sesión y réplica, arranca `uvicorn` y lo reinicia cuando el asistente o la configuración lo piden |
| API y web | `app/main.py`, `app/api/routes/` | FastAPI: API `/api/v1`, rutas de compatibilidad y la interfaz React compilada |
| Esquemas y permisos de ruta | `app/api/schemas.py`, `app/api/dependencies.py` | Validación de entrada y comprobación de identidad, rol, nodo activo y CSRF |
| Almacén documental | `app/storage.py` | Markdown y JSON escritos de forma atómica, auditoría JSONL, vault, tombstones y paquetes de réplica |
| Cuentas y sesión | `app/accounts.py`, `app/auth.py` | Contraseñas `scrypt`, TOTP cifrado, HMAC de tokens, sesiones firmadas y límite de intentos |
| Permisos | `app/permissions.py` | Roles globales y permisos por biblioteca |
| IP flotante y rol | `app/floating_ip.py`, `app/roles.py` | Reclamación en Keepalived y detección del rol del nodo |
| Réplica | `app/replication.py` | Envío, validación y reconciliación de paquetes |
| Material | `app/custody.py`, `app/api/routes/custody.py` | Cifrado autenticado de credenciales y certificados |
| Historial Git | `app/git_repo.py` | Proyección del catálogo y los documentos en un repositorio local |
| Asistente | `app/setup.py` | Validación y guardado de la configuración del nodo |
| Interfaz | `web/src/` | React: Pulso, Documentos, Manuales, Material, Cerebro y Clúster |

`app/main.py` compone la aplicación y no contiene el dominio documental. Los routers viven
en `app/api/routes/` (autenticación, perfil, usuarios y clientes API, sistema, bibliotecas
y categorías, documentos, favoritos, Cerebro, Material, registros y réplica).

## Configuración en dos capas

1. **Plantilla de Docker:** solo el puerto (`PORT`, 7400) y el volumen `/data`, porque
   deben existir antes de que la web arranque.
2. **Asistente y Configuración:** identidad del nodo, modo, publicación, Keepalived, pares,
   políticas y Git. Se validan y se guardan en `/data/.rtfm/config.json` (esquema 1). Los
   secretos se guardan aparte, en `/data/.rtfm/secrets/` con modo `0600`, y las CA privadas
   en `/data/.rtfm/certificates/`.

Al arrancar, el lanzador pasa esos valores al proceso como variables de entorno y apunta
`SESSION_SECRET_FILE`, `REPLICATION_TOKEN_FILE` y `KEEPALIVED_API_KEY_FILE` a los ficheros
de `.rtfm/secrets`. Por eso los secretos no aparecen en `docker inspect`.

Una variable definida explícitamente en el contenedor prevalece sobre la configuración
guardada. Si no hay `config.json` y el contenedor define variables históricas
(`APP_TOKEN`, `SESSION_SECRET`, `REPLICATION_TOKEN`, `KEEPALIVED_API_KEY`, sus `*_FILE` o
cualquier variable de configuración), RTFM arranca en modo heredado y no abre el asistente.

La configuración es **de cada nodo**. El código de incorporación solo comparte el secreto
de sesión, el token de réplica, el servicio de Keepalived y el identificador de
reclamación. La clave de Material no forma parte de esta configuración: se monta aparte y
se indica con `RTFM_CUSTODY_KEY_FILE`.

## Datos en el volumen

| Ruta en `/data` | Contenido |
|---|---|
| `.rtfm/` | Configuración del nodo, secretos y CA privadas |
| `docs/<id>.md`, `meta/<id>.json` | Contenido y metadatos de cada documento |
| `images/<documento>/` | Imágenes privadas |
| `catalog/libraries/`, `catalog/categories/` | Bibliotecas (con su política de acceso) y categorías |
| `auth/users/`, `auth/api-clients/` | Personas y aplicaciones |
| `vault/<documento>/<elemento>/` | Copias recuperables de lo eliminado |
| `custody/<id>.json`, `custody/projects/` | Sobres cifrados de Material y sus proyectos |
| `audit.jsonl` | Auditoría |
| `state.json` | Reloj lógico, última sincronización y estado de cada par |
| `git/` | Proyección Git, si está activa |

Cada entidad replicable lleva una versión `{"clock", "timestamp", "node"}`. El detalle de
cada entidad está en [Modelo de datos](DATA-MODEL.md).

## Navegación

La interfaz usa rutas reales con historial del navegador y acceso directo. Recargar
`/libraries/{id}` o `/documents/{id}` devuelve el mismo frontend y React resuelve la
página. La barra superior reúne Pulso, Documentos, Manuales, Material, Cerebro y Clúster;
el resto de secciones y la cuenta están en el menú «Más». Los registros completos están en
su propia página de ajustes.

## Modos y autoridad

| Modo en el asistente | `ROLE_MODE` | Comportamiento |
|---|---|---|
| Activo fijo · un solo nodo | `active` | Siempre activo. El asistente no lo admite con pares declarados |
| Automático · IP flotante | `auto` | Activo si la IP flotante está en una interfaz local; pasivo si no; sin IP conocida, `unknown` |
| Pasivo fijo · diagnóstico | `passive` | Nunca acepta escrituras |
| Bloqueado | `unknown` | Bloquea escrituras; `/api/health` responde 503 |

En modo `auto`, la IP flotante efectiva es la que devuelve Keepalived o, si no hay
conector, la IP flotante manual (`FLOATING_IP`). El rol se calcula en cada petición
comparando esa IP con las direcciones IPv4 locales (`ip -o -4 addr show` en la red
`host`). `FLOATING_IP` es un respaldo manual, no una segunda autoridad cuando la API de
Keepalived responde.

Solo el nodo activo acepta escrituras; el resto responde `409`. La web de un nodo que no
es activo muestra que está en espera (o que no se puede determinar el nodo activo) y
ofrece abrir el nodo activo.

### Reclamación en Keepalived

Todos los nodos envían la misma reclamación idempotente al Keepalived coordinador:

- `POST <URL>/api/claims` con `Authorization: Bearer fip_…` (permiso `claims:write`) e
  `Idempotency-Key` igual al identificador de reclamación compartido.
- Cuerpo: servicio (por defecto `rtfm`), descripción, puertos (el de RTFM más los
  adicionales) y comprobación de salud (puerto y ruta `/api/health`).
- La respuesta aporta la IP flotante. RTFM rechaza una reclamación de otro servicio.

La reclamación se hace al arrancar y en cada ciclo de fondo. Parar un nodo no la libera,
porque pertenece a la instalación y no a una réplica concreta. Keepalived decide qué nodo
sostiene la IP con la ruta de salud: `/api/health` devuelve 503 cuando el rol es
`unknown`.

El conector exige HTTPS hacia hosts remotos salvo opt-in explícito
(`KEEPALIVED_ALLOW_INSECURE_HTTP`); HTTP hacia loopback se admite siempre. Verifica TLS con
las autoridades del sistema o con `KEEPALIVED_CA_FILE`, limita la respuesta a 1 MiB y nunca
escribe la clave en estado, auditoría ni respuestas.

## Catálogo recursivo

Una biblioteca es una raíz independiente. Las categorías usan `parent_id`; `null` significa
raíz de biblioteca. Antes de crear o mover se valida que el padre pertenezca a la misma
biblioteca y que la cadena de ancestros no alcance la propia categoría. No existe una
profundidad fijada en código.

Los documentos conservan `library_id` y `category_id`. `category_id=null` representa un
documento situado directamente en la biblioteca.

Cada biblioteca contiene una política `access`. `mode=open` aplica el rol global de la
identidad; `mode=restricted` exige una concesión para `user` o `api_client`. El rol
efectivo es el menor entre rol global y concesión. Las cuentas humanas con control total
constituyen la vía de recuperación. Las lecturas de biblioteca solo incluyen
`access_mode` y rol efectivo; la lista de concesiones queda en el endpoint administrativo.

## Réplica

Cada `SYNC_INTERVAL_SECONDS` (300 s por defecto, mínimo 30) el nodo renueva la reclamación
de Keepalived y, si es activo, envía su paquete a cada par y purga del vault lo que supera
la retención (`RETENTION_DAYS`, 90 días por defecto). `POST /api/v1/sync` lanza el envío al
momento.

El paquete (esquema 6) es una instantánea completa: bibliotecas, categorías, personas,
aplicaciones, entradas y proyectos de Material, documentos con sus imágenes, vault,
auditoría y reloj. El receptor aplica cada entidad solo si su versión es mayor
(`clock`, `timestamp`, `node`). Si el receptor tenía cambios más recientes, devuelve su
propio paquete en `newer_bundle` y el activo lo incorpora con las mismas reglas.

- Desde 0.16.3, el activo acepta esa respuesta hasta `MAX_REPLICATION_MB`, el mismo límite
  que usa al enviar.
- Desde 0.16.4, el activo aplica ese paquete y guarda solo un resumen
  (`newer_bundle_received`). El paquete nunca se escribe en `state.json`, en la auditoría
  ni en `/api/v1/status`, porque contiene cuentas, tokens y Material. El estado de cada
  par incluye el motivo del último fallo.

El contrato completo está en [Contrato de replicación](REPLICATION-CONTRACT.md).

## Material cifrado

- Cada entrada se guarda como un sobre AES-256-GCM: nonce aleatorio de 12 bytes y datos
  asociados con el identificador, el proyecto, el estado y la versión de la entrada. Un
  sobre movido a otra entrada o versión no se puede descifrar.
- La clave maestra son 32 bytes en Base64 (`RTFM_CUSTODY_KEY_FILE` o `RTFM_CUSTODY_KEY`).
  Se monta fuera de `/data`, es la misma en todos los nodos y no viaja por la réplica. Los
  sobres y tombstones sí.
- Toda ruta de Material exige HTTPS. Las personas necesitan control total y cookie
  Secure; las aplicaciones, un token individual y permiso de uso en cada entrada (y uno
  aparte para la clave privada de un certificado).
- Desde 0.16.5, una aplicación con control total puede crear, cambiar y eliminar entradas
  y proyectos de Material. El material antiguo ligado a una biblioteca sigue reservado a
  las personas.
- Leer un valor (`/use`) exige el nodo activo y queda auditado.
- Sin clave, Material responde `503`; con una clave distinta, no se puede descifrar.

La operación está descrita en [Credenciales y certificados](CUSTODY.md).

## Cerebro

`GET /api/v1/cerebro` construye un grafo con los documentos activos que la identidad puede
leer y los enlaces Markdown entre ellos (`/documents/{id}`), más el material citado
(`/custody/{proyecto}/{entrada}`) solo por su nombre y solo si la identidad puede usarlo.
La vista y el documento elegido se guardan en la dirección; la preferencia de vista, en el
navegador.

## Exportación de documentos a PDF

La vista de lectura exporta cualquier documento mediante el motor de impresión del
navegador. Antes de abrir el diálogo espera las imágenes privadas ya autenticadas y los
diagramas Mermaid renderizados. Una hoja de impresión A4 oculta la interfaz del portal y
adapta tablas, bloques de código, imágenes y diagramas. El contenido no se envía a un
conversor externo.

## Historial Git

Git es una proyección portable, no el bloqueo transaccional. Registra:

- `catalog/libraries/*.json`;
- `catalog/categories/*.json`;
- `documents/{id}/metadata.json`;
- `documents/{id}/content.md` mientras el contenido no esté eliminado;
- `documents/{id}/images/*` con binario y metadatos mientras el documento no esté
  eliminado.

No incluye cuentas, aplicaciones, favoritos ni Material. La auditoría JSONL sigue siendo
la fuente operativa para búsquedas, filtros y réplica.

## Límites conocidos de 0.16

- La réplica envía siempre la instantánea completa, incluida toda la auditoría. El tamaño
  crece con imágenes, vault y auditoría y está acotado por `MAX_REPLICATION_MB`. No hay
  lotes por cursor ni firma por lote; la confianza se basa en el token compartido.
- La réplica es asíncrona: lo escrito en el activo durante el último intervalo solo está
  en ese nodo hasta el siguiente envío.
- Última escritura gana por entidad: si dos nodos editan a la vez el mismo documento (por
  ejemplo, durante un relevo), se conserva la versión mayor y la otra no pasa al vault.
- La comprobación de «cambios más recientes» de un pasivo solo mira entidades y
  documentos; el vault y la auditoría no la disparan.
- Restaurar una copia antigua en un solo nodo no hace retroceder el clúster: los demás
  nodos le devuelven sus versiones más recientes.
- La configuración es por nodo y solo se puede cambiar mientras ese nodo es activo
  (`PUT /api/v1/configuration` exige nodo activo).
- La búsqueda cubre título, resumen y etiquetas, no el contenido.
- El progreso de los manuales se guarda en el navegador de cada persona.
- No hay grupos de permisos ni directorios externos.
- La rotación de la clave maestra de Material no está automatizada.
- `APP_TOKEN` se mantiene solo por compatibilidad con instalaciones antiguas.
- Dos contenedores nunca deben usar el mismo volumen a la vez.
- La serie `0.x` es experimental. No expongas RTFM fuera de una red de confianza sin HTTPS
  y una revisión del despliegue.
