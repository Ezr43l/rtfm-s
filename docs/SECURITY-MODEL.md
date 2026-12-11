# Modelo de seguridad

## Estado implementado en 0.16.5

### Autoridad y escrituras

- el nodo activo es el único que admite mutaciones; un pasivo o un nodo con rol `unknown`
  responde `409` aunque la credencial sea válida;
- el rol se decide por la presencia real de la IP flotante en el nodo, no por su nombre;
- `/api/health` responde `503` con rol `unknown` para que Keepalived no asigne la IP a un
  nodo que no puede decidir.

### Asistente inicial

- mientras la instancia no está configurada, `POST /api/v1/setup` no pide credenciales:
  solo rechaza un `Origin` distinto del propio y una instancia ya configurada. Hay que
  completarlo nada más crear el contenedor;
- el asistente crea la cuenta propietaria persistente o, con un código de incorporación,
  une el nodo a un clúster existente sin crear cuentas locales;
- el código de incorporación contiene el secreto de sesión y el token de réplica; es una
  credencial temporal.

### Personas y sesiones

- las contraseñas usan `scrypt` con sal aleatoria y una longitud mínima configurable
  (12 como mínimo);
- el nombre visible, el usuario y la contraseña son editables desde el perfil;
- cambiar la contraseña, activar TOTP o desactivarlo invalida las sesiones anteriores;
- TOTP usa SHA-1, seis dígitos y periodos de 30 segundos; el alta ofrece QR y clave
  manual y emite diez códigos de recuperación de un solo uso;
- el secreto TOTP se cifra con una clave derivada de `SESSION_SECRET` y los códigos de
  recuperación se conservan solo como HMAC;
- la cookie `rtfm_session` es `HttpOnly`, `SameSite=Strict` y lleva `Secure` cuando la
  instalación lo configura;
- cada sesión tiene expiración (12 h por defecto) y un token CSRF aleatorio; las
  mutaciones con cookie rechazan peticiones sin `X-CSRF-Token` válido;
- los intentos de acceso se limitan por usuario y origen (5 en 300 s por defecto);
- solo una persona con `full_control` administra identidades y debe reconfirmar su
  contraseña y, cuando esté activo, su segundo factor;
- la última persona activa con `full_control` no puede desactivarse ni degradarse;
- cualquier cuenta humana, incluida `reader`, puede modificar sus propios favoritos; los
  clientes API no tienen perfil personal.

### Roles y bibliotecas

- las personas y las aplicaciones usan `reader`, `operator` o `full_control`;
- `reader` consulta; `operator` crea, edita, mueve, archiva y desarchiva;
- `full_control` añade el envío a la papelera, la restauración, la eliminación de
  bibliotecas y categorías vacías y la sincronización manual;
- los permisos se comprueban en la API, además de adaptar los controles visibles;
- cada biblioteca puede ser `open` o `restricted`; en modo restringido las concesiones se
  asignan a una persona o cliente API concreto;
- el rol global es siempre el techo de la concesión local y nunca puede elevarse desde una
  biblioteca;
- una identidad sin concesión recibe `404` para no revelar la existencia de una
  biblioteca o documento restringido;
- las cuentas humanas con `full_control` conservan acceso de recuperación a toda
  biblioteca; los clientes API y `APP_TOKEN` no tienen ese acceso;
- la política alcanza catálogo, categorías, documentos, imágenes, favoritos, búsqueda,
  etiquetas, archivado, papelera, métricas y Cerebro;
- los registros completos y su exportación solo son accesibles a una persona con
  `full_control`, porque agregan contexto de varias bibliotecas.

### Aplicaciones (clientes API)

- cada aplicación tiene token, rol, estado, caducidad opcional, rotación, revocación y
  último uso independientes;
- el token completo se entrega una vez; se almacenan solo su prefijo y su HMAC (clave
  derivada de `SESSION_SECRET`);
- un cliente API con `full_control` nunca gestiona personas ni autenticación. Sobre los
  tokens de aplicaciones, incluido el suyo, solo puede listar, rotar, deshabilitar y
  eliminar. No crea aplicaciones, no cambia nombres ni roles y no reactiva accesos;
- rotar mantiene válido el token anterior 30 minutos y guarda el nuevo cifrado en Material,
  en la entrada vinculada a la aplicación y con permiso de uso solo para ella. Quien rota
  desde la API recibe la ubicación, nunca el valor. Deshabilitar, revocar o eliminar
  anulan también el token anterior en gracia;
- `APP_TOKEN` es una credencial heredada: exige `X-Actor`, actúa con control total y no
  puede usar Material ni gestionar tokens.

### Material

- los valores se cifran con AES-256-GCM y datos asociados ligados a la entrada y su
  versión; la clave maestra se monta fuera de `/data`, es la misma en todos los nodos y no
  viaja por la réplica;
- toda ruta de Material exige HTTPS. Una persona necesita `full_control` y una instalación
  con cookie Secure; una aplicación, un token individual y permiso de uso en la entrada
  (y un permiso aparte para la clave privada de un certificado);
- un cliente API con control total puede ver el catálogo de Material (nombres y permisos,
  nunca valores ni notas), conceder o retirar el permiso de uso de cualquier entrada a
  cualquier aplicación activa y, desde 0.16.5, crear, cambiar y eliminar entradas y
  proyectos en cualquier proyecto. La aplicación que crea una entrada o un proyecto recibe
  permiso de uso sobre él. El material antiguo ligado a una biblioteca sigue reservado a
  las personas;
- rotar una entrada completa sin indicar `api_clients` conserva sus permisos de uso;
- leer un valor exige el nodo activo y queda auditado con identidad, entrada y parte
  accedida; un uso denegado también se audita.

### Réplica y conector

- el token de réplica es distinto del acceso web/API;
- la réplica solo acepta esquema 6 desde nodos declarados en `PEERS`, limita cuerpos y
  respuestas con `MAX_REPLICATION_MB`, exige HTTPS remoto por defecto y admite CA privada;
- desde 0.16.4, el paquete completo que devuelve un par con cambios más recientes se
  aplica y no se guarda: el estado de réplica, la auditoría y `/api/v1/status` solo
  reciben un resumen;
- `KEEPALIVED_API_KEY` se usa solo como Bearer hacia el panel y nunca se escribe en estado,
  auditoría ni respuestas; el conector exige HTTPS para hosts remotos salvo opt-in
  explícito y admite una CA privada.

### Respuestas y estado

- el estado detallado (`/api/v1/status`) exige identidad; el estado público no expone
  pares, Git ni rutas;
- las respuestas añaden CSP, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy` y
  `Permissions-Policy`; HSTS se activa cuando HTTPS y la cookie Secure están configurados;
  las respuestas de `/api/` llevan `Cache-Control: no-store`;
- los tokens y secretos no forman parte de documentos, metadatos, auditoría ni Git.

La identidad propietaria histórica se normaliza a `full_control`. Una biblioteca anterior a
`0.4.1`, sin campo `access`, se interpreta como abierta; una política presente pero
malformada falla cerrada como restringida sin concesiones.

## Secretos

- nunca se escriben en Git, imágenes, logs, documentos ni vault;
- en una instalación nueva, el lanzador genera `session-secret` y `replication-token` en
  `/data/.rtfm/secrets/` con modo `0600`; el asistente añade allí la clave de Keepalived.
  El proceso los recibe mediante `*_FILE`, así que no aparecen en `docker inspect`;
- la plantilla Unraid tiene exactamente dos campos (puerto y datos) y no monta secretos;
- `APP_TOKEN`, `SESSION_SECRET`, `REPLICATION_TOKEN`, `KEEPALIVED_API_KEY` y
  `RTFM_CUSTODY_KEY` también se aceptan como variable o como `*_FILE`, nunca ambos a la vez.
  Un `*_FILE` debe ser un fichero regular, sin enlaces simbólicos ni duros, de 64 KiB como
  máximo, con propietario `10001` y modo `0400` o `0600`, o propietario `root` sin
  escritura ni ejecución para grupo u otros;
- `SESSION_SECRET` debe ser largo, aleatorio e idéntico en los nodos. Firma sesiones,
  deriva el HMAC de los tokens API y cifra TOTP: cambiarlo invalida sesiones y tokens y
  exige un procedimiento de rotación. No debe modificarse en un único nodo;
- la cookie Secure solo se activa cuando toda entrada web usa HTTPS; el asistente la
  rechaza con esquema público HTTP;
- los encabezados `X-Forwarded-*` solo se aceptan desde las IPs o redes exactas de
  `FORWARDED_ALLOW_IPS`; el asistente rechaza el comodín `*`;
- la clave `fip_…` de Keepalived debe tener solo el permiso `claims:write`;
- la clave maestra de Material se guarda en un respaldo con acceso separado del volumen.

## Operaciones destructivas

Eliminar un documento crea tombstone y copia de vault. Las categorías y bibliotecas no se
eliminan si contienen elementos. La purga física se limita al contenido del vault una vez
cumplida la retención; el tombstone continúa evitando resurrecciones durante la réplica.

Revocar accesos y cambiar permisos de biblioteca requiere una persona con control total,
reconfirmación de contraseña y segundo factor si lo tiene activo. Las personas también
reconfirman al rotar, deshabilitar o eliminar aplicaciones; los clientes API lo hacen con
su propio token. Cada operación genera auditoría sin secretos.

## Imágenes y diagramas

Las imágenes subidas son privadas: se sirven por un endpoint autenticado, se limita su
tamaño, se comprueba la firma de PNG, JPEG, WebP o GIF y no se admite SVG subido. Siguen el
vault, la réplica y la proyección Git del documento. Mermaid se ejecuta localmente con
`securityLevel=strict`; no habilita HTML ni acciones de clic definidas por el documento.

## Modelo objetivo

La evolución prevista incluye sesiones administrables, TOTP obligatorio para
administradores, concesiones por grupos, réplica por lotes firmados y rotación asistida de
la clave maestra de Material. Se evaluará Argon2id como evolución del hash de contraseñas.

HTTPS y una revisión del despliegue siguen siendo necesarios antes de exponer RTFM fuera de
una LAN o VPN de confianza.
