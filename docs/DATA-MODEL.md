# Modelo de datos

Describe las entidades de RTFM 0.16.5 tal como las guarda `app/storage.py` en el volumen
`/data`.

## Organización implementada

| Entidad | Propósito | Ubicación en `/data` |
|---|---|---|
| `library` | raíz documental creada por el usuario | `catalog/libraries/{id}.json` |
| `category` | carpeta recursiva | `catalog/categories/{id}.json` |
| `document` | unidad estable de contenido | `docs/{id}.md` y `meta/{id}.json` |
| `document_image` | imagen privada versionada | `images/{document_id}/` |
| `tag` | clasificación transversal | lista normalizada en el documento |
| `vault_item` | contenido eliminado recuperable | `vault/{document_id}/{elemento}/` |
| `audit_event` | operación inmutable | `audit.jsonl` |
| `user` | persona: contraseña, rol, segundo factor y favoritos | `auth/users/{id}.json` |
| `api_client` | aplicación y HMAC de su token | `auth/api-clients/{id}.json` |
| `custody` | sobre cifrado de una entrada de Material | `custody/{id}.json` |
| `custody_project` | proyecto de Material y aplicaciones elegibles | `custody/projects/{id}.json` |

Además, `state.json` guarda el reloj lógico, la última sincronización, la última réplica
aplicada y el estado de cada par, y `.rtfm/` guarda la configuración del nodo, sus secretos
y sus CA privadas (ver [Arquitectura](ARCHITECTURE.md)).

No existen bibliotecas, nodos, proyectos ni categorías codificados en la aplicación. Una
estructura como `Servidores > Nodo principal > Contenedores` la crea el usuario y puede ser
distinta en cada biblioteca.

## Biblioteca

Campos principales: `id`, `name`, `slug`, `description`, `icon`, `color`, `position`,
`category_sort`, `access`, `status`, autoría, fechas y `version`.

`access` contiene:

- `mode`: `open` o `restricted`;
- `grants`: lista de `{subject_type, subject_id, role}` para `user` o `api_client`;
- una combinación de tipo e identificador solo puede aparecer una vez.

El rol efectivo es el mínimo entre el rol global y la concesión. Si falta `access` por
proceder de `0.4.0` o anterior, se aplica `{mode: open, grants: []}` sin reescribir el
dato. Si el campo existe pero es inválido, se normaliza de forma conservadora a una
política restringida vacía. La política forma parte de la versión de la biblioteca, la
auditoría y el paquete de réplica.

`category_sort` es `manual` o `alphabetical`. Una biblioteca solo se puede eliminar cuando
no contiene categorías ni documentos vivos.

## Categoría

Campos principales: `id`, `library_id`, `parent_id`, `name`, `description`, `position`,
`status`, autoría, fechas y `version`.

Invariantes:

- el padre pertenece a la misma biblioteca;
- una categoría nunca es ancestro de sí misma;
- una categoría con hijos o documentos no se elimina;
- `parent_id=null` significa raíz, no ausencia de organización.

Las posiciones se interpretan entre categorías hermanas. Cambiar a orden alfabético no
elimina el orden manual guardado.

## Documento

El contenido vive en `docs/{id}.md`; los metadatos en `meta/{id}.json`.

Campos principales: `id`, `library_id`, `category_id`, `title`, `slug`, `summary`, `tags`,
`position`, `status`, `author`, fechas, `updated_by` y `version`.

`status` distingue `active`, `archived` y `deleted`. Archivar no mueve contenido al vault.
Eliminar conserva una copia recuperable en el vault y convierte el documento en tombstone.

Un manual es un documento con la etiqueta `manual`; no es una entidad aparte. El progreso
de lectura vive en el navegador de cada persona, no en el volumen.

## Imagen documental

Los binarios viven en `images/{document_id}/` junto a metadatos que conservan
identificador, nombre original, tipo MIME, tamaño, autoría, fecha y versión. El Markdown
utiliza una URL autenticada estable; el archivo nunca se publica como estático. Al eliminar
el documento, sus imágenes viajan al mismo elemento del vault y se restauran con él.

## Cuenta

Contiene identidad, rol, estado, hash `scrypt`, versión de sesión, favoritos personales y
configuración TOTP. El secreto TOTP está cifrado; los códigos de recuperación solo existen
como HMAC y se eliminan al usarlos. Se replica con la misma versión lógica que el catálogo
para que un relevo acepte las mismas credenciales.

La representación pública excluye el hash de contraseña y la estructura TOTP. Es la única
representación permitida en respuestas y eventos de auditoría. Las cuentas no se proyectan
al repositorio Git.

No se permite degradar ni desactivar la última cuenta humana activa con `full_control`.
Las contraseñas restablecidas por un administrador obligan a cambiarlas en el siguiente
acceso.

`favorites` es un mapa privado de identificador documental a fecha de marcado. No modifica
el documento ni los favoritos de otras personas. Se replica y audita como preferencia de
cuenta, pero no se proyecta a Git.

## Cliente API

Contiene nombre, descripción, rol, estado, caducidad opcional, prefijo identificativo
(`token_prefix`), HMAC del token (`token_hash`), último uso y `material_entry`: la entrada
de Material (`scope_id`, `entry_id`) que guarda su token. El cliente no guarda el token
completo; tras una rotación vive cifrado en esa entrada de Material.

Los estados son `active`, `disabled`, `revoked` y `deleted`. Revocar o eliminar borra el
hash utilizable. Rotar emite un token nuevo y conserva el HMAC anterior en
`previous_token_hash` hasta `previous_token_expires_at` (30 minutos). Deshabilitar,
revocar o eliminar descartan ese periodo de gracia.

Un cliente API con `full_control` puede operar sobre contenido, rotar, deshabilitar o
eliminar aplicaciones y, desde 0.16.5, crear, cambiar, eliminar y conceder entradas y
proyectos de Material. Nunca administra personas ni crea, renombra, reasigna roles o
reactiva aplicaciones.

## Entrada de Material

El registro visible en disco solo contiene `id`, `library_id` (el proyecto o, en el
material antiguo, la biblioteca de origen), `status` (`active` o `deleted`), `version` y,
si está activa, `envelope`. El sobre es AES-256-GCM sobre un JSON con:

- `name`, `kind` (`password`, `token`, `ssh`, `file`, `certificate`), `services`,
  `filename`;
- `username` y `url` de un inicio de sesión;
- `notes`, `catalog_status` (`active`, `review`, `archived`) y `review_note`;
- `value` y, en un certificado, `private_key` y el resumen `certificate`;
- `api_clients` y `api_private_key_clients`: las aplicaciones con permiso de uso del valor
  y de la clave privada.

Los datos asociados del cifrado incluyen identificador, proyecto, estado y versión. Una
entrada eliminada queda como tombstone sin sobre. Los valores ocupan como máximo 256 KiB.

## Proyecto de Material

Campos: `id`, `name`, `api_clients` (aplicaciones elegibles para recibir permiso en sus
entradas), `status` y `version`. El material creado en 0.5.0 ligado a una biblioteca
conserva los permisos de esa biblioteca y no tiene proyecto propio.

## Evento de auditoría

Cada línea de `audit.jsonl` contiene `event_id`, `operation_id`, `action`, `source`,
`level`, `actor`, `document_id`, `entity_type`, `entity_id`, `timestamp`, `node`,
`version`, `before`, `after` y `result`. Nunca contiene secretos.

## Versión y conflicto

```json
{
  "clock": 42,
  "timestamp": "2026-08-20T15:00:00Z",
  "node": "atlas"
}
```

Las comparaciones usan reloj, fecha y nodo, en ese orden. Una entidad remota solo sustituye
a la local si su clave de versión es mayor. `event_id` deduplica la auditoría al
replicarla; `operation_id` queda para la idempotencia futura.

## Próximas entidades

Grupos de permisos, fragmentos, adjuntos no visuales y revisiones publicadas se
incorporarán sobre identificadores estables. No se añadirán como campos inconexos en
documentos.
