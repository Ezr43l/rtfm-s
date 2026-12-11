# Contrato de replicación y HA

Describe la réplica implementada en RTFM 0.16.5 (`app/replication.py`,
`app/api/routes/replication.py` y `DocumentStore.export_bundle`/`merge_bundle`).

## Roles

- `active`: tiene la IP flotante; acepta mutaciones y origina sincronizaciones.
- `passive`: lectura, recepción de paquetes y estado; no acepta mutaciones.
- `unknown`: no puede decidir con seguridad; bloquea escrituras y `/api/health` responde
  `503`.

El rol se decide por la presencia real de la IP flotante en una interfaz local y no por el
nombre del nodo ni por una preferencia de configuración. `ROLE_MODE=active|passive` queda
para instalaciones de un solo nodo y diagnóstico.

## Ciclo

Cada `SYNC_INTERVAL_SECONDS` (300 s por defecto, mínimo 30) un nodo activo envía su
paquete a cada par declarado en `PEERS` y después purga el vault según la retención.
`POST /api/v1/sync` (control total) lanza el envío al momento. Un nodo que no es activo
responde `skipped`; sin token de réplica, `blocked`.

Los pares se declaran por su dirección directa, nunca por la IP flotante.

## Paquete

La unidad de réplica es una instantánea completa y reconciliable de esquema 6:

| Campo | Contenido |
|---|---|
| `schema_version`, `node`, `clock` | Esquema, nodo emisor y reloj lógico |
| `libraries`, `categories` | Catálogo, con la política de acceso y el modo de orden de cada biblioteca |
| `users`, `api_clients` | Personas (con favoritos, hash de contraseña y TOTP cifrado) y aplicaciones (HMAC del token) |
| `custody`, `custody_projects` | Sobres cifrados de Material, tombstones y proyectos |
| `documents` | Metadatos, contenido e imágenes en Base64 de cada documento, incluidos los eliminados |
| `vault` | Elementos recuperables con su contenido e imágenes |
| `audit` | Auditoría completa |

Los hashes, sobres y secretos cifrados necesarios para un relevo viajan solo por el canal
interno autenticado; nunca se proyectan en Git. La clave maestra de Material no viaja.

## Transporte

El emisor envía `POST {par}/api/internal/receive` con `Content-Type: application/json`,
`X-Replication-Token` y `X-RTFM-Source-Node`. Verifica HTTPS con el almacén del sistema o
con `REPLICATION_CA_FILE`. HTTP hacia otro host requiere
`REPLICATION_ALLOW_INSECURE_HTTP=true` y no es apto para redes no confiables; HTTP hacia
loopback se admite siempre.

`/api/v1/internal/receive` y `/api/internal/status` (o `/api/v1/internal/status`) usan la
misma credencial. Estas rutas no son para integraciones.

## Recepción

El receptor:

1. comprueba el token de réplica, el tipo de contenido (`415`) y el tamaño (`413` por
   encima de `MAX_REPLICATION_MB`);
2. valida el esquema 6, que `node` esté declarado en `PEERS` y no sea él mismo, que
   `X-RTFM-Source-Node` coincida con `node`, la forma de las listas y la forma de cada
   registro y proyecto de Material (`400` si algo falla);
3. responde `409` si él mismo es activo: un activo nunca acepta un paquete como
   sustitución;
4. anota si tiene alguna entidad o documento con versión mayor que la del paquete;
5. aplica cada entidad y cada documento solo si la versión remota es mayor que la local;
6. añade el vault y la auditoría (esta, por `event_id`), adelanta su reloj al mayor visto,
   actualiza la proyección Git si cambió algo y audita la recepción;
7. responde `{"status": "applied", "applied", "ignored", "audit_added"}` y, si en el paso 4
   tenía cambios más recientes, añade su propio paquete completo en `newer_bundle`.

## Conflictos

La versión de cada entidad es `{"clock", "timestamp", "node"}` y se compara como tupla en
ese orden. Una entidad remota solo sustituye a la local si su clave es mayor (última
escritura gana, por entidad). Una eliminación produce tombstone con la misma prioridad que
una edición: un tombstone más nuevo borra el contenido y las imágenes locales del
documento, y una copia antigua nunca resucita un tombstone más nuevo.

## Cambios más recientes en un pasivo (`newer_bundle`)

Un pasivo puede tener cambios más recientes que el activo, por ejemplo si fue activo unos
minutos durante un despliegue. Los devuelve en `newer_bundle` y el emisor:

- acepta la respuesta hasta `MAX_REPLICATION_MB`, el mismo límite que usa al enviar (desde
  0.16.3; antes la rechazaba por encima de 2 MiB y esos cambios se quedaban en el pasivo).
  Las respuestas de error se cortan a 64 KiB;
- la valida con las mismas reglas de recepción y la incorpora con las mismas reglas de
  conflicto;
- desde 0.16.4, guarda solo un resumen (`newer_bundle_received`, `reconciled_from_peer`).
  El paquete devuelto contiene cuentas, tokens y Material y nunca se escribe en
  `state.json`, en la auditoría ni en `/api/v1/status`.

## Estado de cada par

Tras cada envío, el activo guarda en `state.json` el resultado por par: fecha, código HTTP,
`ok`, el resumen de la respuesta y, si falló, `error` con el motivo (incluido un error de
reconciliación). `GET /api/v1/status` lo expone a identidades autenticadas; Clúster y Pulso
muestran el motivo del último fallo.

## Recuperación

- un nodo que vuelve recibe la instantánea completa del activo en el siguiente ciclo;
- si tenía cambios más recientes, los devuelve por `newer_bundle`;
- restaurar una copia antigua en un solo nodo no hace retroceder el clúster: los demás le
  devuelven sus versiones más recientes. Para volver atrás todo el clúster hay que
  restaurar todos los nodos desde la misma parada;
- toda aplicación de réplica queda auditada;
- la purga física del vault no elimina el tombstone.

## Límites y evolución pendiente

- el paquete es siempre completo, incluida toda la auditoría, y crece con imágenes, vault
  y auditoría;
- no hay lotes por cursor, firma por lote ni anti-replay granular: la confianza se basa en
  el token compartido entre nodos;
- la réplica es asíncrona: lo escrito en el activo durante el último intervalo solo está en
  ese nodo hasta el siguiente envío;
- la detección de `newer_bundle` solo mira entidades y documentos, no vault ni auditoría;
- si dos nodos editan a la vez el mismo documento, se conserva la versión mayor y la otra
  no pasa al vault.

La evolución prevista es una réplica por operaciones idempotentes con cursor, que no
repita todo el historial y siga sin poder borrar información más nueva del receptor.
