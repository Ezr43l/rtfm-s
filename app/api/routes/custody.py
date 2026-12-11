from __future__ import annotations

import base64
import re
import uuid
from datetime import datetime, timezone
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from ...auth import Identity
from ...custody import (
    MAX_ENCODED_LENGTH,
    CustodyError,
    custody_cipher,
    decode_value,
    describe_certificate,
    seal,
    unseal,
)
from ...permissions import LIBRARY_ACCESS_RESTRICTED, ROLE_FULL_CONTROL, normalize_library_access
from ..dependencies import (
    require_full_control_read,
    require_human_full_control,
    require_human_full_control_read,
    require_identity,
    require_library_access,
    require_mutation,
    require_token_operator,
    services,
)


router = APIRouter(prefix="/custody", tags=["custody"])
DEFAULT_ENTRY_SCOPE = uuid.uuid5(uuid.NAMESPACE_URL, "urn:rtfm:custody:default-entry-scope")
Kind = Literal["token", "password", "ssh", "file", "certificate"]
EncodedValue = Annotated[SecretStr, Field(max_length=MAX_ENCODED_LENGTH)]


ServiceName = Annotated[str, Field(min_length=1, max_length=80)]
CatalogStatus = Literal["active", "review", "archived"]


class EntryDetails(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=160)
    services: list[ServiceName] = Field(default_factory=list, max_length=12)
    filename: str | None = Field(default=None, min_length=1, max_length=180)
    username: str | None = Field(default=None, max_length=320)
    url: str | None = Field(default=None, max_length=2048)
    notes: str | None = Field(default=None, max_length=4000)
    catalog_status: CatalogStatus = "active"
    review_note: str | None = Field(default=None, max_length=400)

    @field_validator("filename")
    @classmethod
    def validate_filename(cls, value: str | None) -> str | None:
        if value is not None and (value in {".", ".."} or re.search(r'[\\/<>:"|?*\x00-\x1f\x7f]', value)):
            raise ValueError("Indica un nombre de archivo sin ruta ni caracteres de control")
        return value

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: str | None) -> str | None:
        if value and re.search(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff]", value):
            raise ValueError("El usuario debe ir en una sola línea")
        return value or None

    @field_validator("url")
    @classmethod
    def validate_login_url(cls, value: str | None) -> str | None:
        if not value:
            return None
        try:
            parsed = urlsplit(value)
            valid = (
                parsed.scheme in {"http", "https"} and bool(parsed.hostname) and "@" not in parsed.netloc
                and (parsed.port is None or parsed.port > 0)
                and not re.search(r"[\s\\\x00-\x1f\x7f-\x9f\ud800-\udfff]", value)
            )
        except ValueError:
            valid = False
        if not valid:
            raise ValueError("Indica una URL HTTP o HTTPS sin credenciales incorporadas")
        return value

    @field_validator("services")
    @classmethod
    def deduplicate_services(cls, values: list[str]) -> list[str]:
        names = {}
        for value in values:
            names.setdefault(value.casefold(), value)
        return list(names.values())


class EntryWrite(EntryDetails):
    kind: Kind
    value: EncodedValue
    private_key: EncodedValue | None = None
    api_clients: list[uuid.UUID] = Field(default_factory=list, max_length=100)
    api_private_key_clients: list[uuid.UUID] = Field(default_factory=list, max_length=100)


class EntryUpdate(EntryDetails):
    kind: Kind | None = None


class EntryValue(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: EncodedValue
    private_key: EncodedValue | None = None
    filename: str | None = Field(default=None, min_length=1, max_length=180)

    _validate_filename = field_validator("filename")(EntryDetails.validate_filename)


class EntryAccess(BaseModel):
    model_config = ConfigDict(extra="forbid")

    api_clients: list[uuid.UUID] = Field(default_factory=list, max_length=100)
    api_private_key_clients: list[uuid.UUID] = Field(default_factory=list, max_length=100)


class ProjectWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=160)
    api_clients: list[uuid.UUID] = Field(default_factory=list, max_length=100)


def secure_store(request: Request, identity: Identity):
    container = services(request)
    if request.url.scheme != "https" or (
        identity.identity_type == "person" and not container.settings.session_cookie_secure
    ):
        raise HTTPException(403, "El material del proyecto requiere HTTPS y cookies seguras para sesiones personales")
    if identity.identity_type == "person" and identity.role != ROLE_FULL_CONTROL:
        raise HTTPException(403, "El material del proyecto requiere una cuenta personal con control total")
    if identity.identity_type != "person" and not identity.api_client_id:
        raise HTTPException(403, "El material del proyecto requiere una identidad API individual")
    if not container.settings.custody_key:
        raise HTTPException(503, "El almacén cifrado no está configurado")
    try:
        cipher = custody_cipher(container.settings.custody_key)
    except CustodyError as error:
        raise HTTPException(503, str(error)) from None
    return container.store, cipher


def context(request: Request, identity: Identity, scope_id: uuid.UUID):
    store, cipher = secure_store(request, identity)
    project = store.get_custody_project(str(scope_id))
    if project:
        clients = set(project["api_clients"])
        if identity.identity_type == "api" and identity.api_client_id not in clients:
            raise HTTPException(404, "Proyecto no encontrado")
        return store, cipher, clients

    # v0.5.0 envelopes bind their original library UUID. Preserve the old ACL
    # and references for these entries; new entries always require a project.
    if not store.list_custody(str(scope_id)):
        raise HTTPException(404, "Proyecto no encontrado")
    library, _ = require_library_access(request, identity, str(scope_id))
    policy = normalize_library_access(library.get("access"))
    if policy["mode"] != LIBRARY_ACCESS_RESTRICTED:
        raise HTTPException(404, "Proyecto no encontrado")
    return store, cipher, {
        grant["subject_id"] for grant in policy["grants"] if grant["subject_type"] == "api_client"
    }


def write_context(request: Request, identity: Identity, scope_id: uuid.UUID):
    """Scope for changing Material: people keep `context`; full-control applications act on any
    project, as they already may grant any catalog entry, but never on library-bound legacy envelopes."""
    if identity.identity_type == "person":
        return context(request, identity, scope_id)
    store, cipher = secure_store(request, identity)
    project = store.get_custody_project(str(scope_id))
    if not project:
        if store.list_custody(str(scope_id)):
            raise HTTPException(409, "Este material antiguo solo lo cambia una persona desde su biblioteca")
        raise HTTPException(404, "Proyecto no encontrado")
    return store, cipher, set(project["api_clients"])


def public_project(project: dict, identity: Identity) -> dict:
    public = {"id": project["id"], "name": project["name"], "legacy": False}
    if identity.identity_type == "person":
        public["api_clients"] = project["api_clients"]
    return public


def visible_projects(request: Request, identity: Identity, store) -> list[dict]:
    projects = [
        public_project(project, identity)
        for project in store.list_custody_projects()
        if identity.identity_type == "person" or identity.api_client_id in project["api_clients"]
    ]
    for scope in store.legacy_custody_scopes():
        try:
            context(request, identity, uuid.UUID(scope))
        except HTTPException as error:
            if error.status_code != 404:
                raise
            continue
        library = store.get_library(scope)
        projects.append({"id": scope, "name": library["name"], "legacy": True})
    return sorted(projects, key=lambda project: str(project["name"]).casefold())


def active_api_clients(store) -> list[dict]:
    return [client for client in store.list_api_clients() if client["status"] == "active" and not client.get("expired")]


@router.get("/projects")
def list_projects(request: Request, identity: Identity = Depends(require_identity)):
    store, _ = secure_store(request, identity)
    with store.lock:
        result = {"items": visible_projects(request, identity, store)}
        if identity.identity_type == "person":
            result["clients"] = [
                {"id": client["id"], "name": client["name"]}
                for client in active_api_clients(store)
            ]
    return result


@router.get("/entries")
def list_all_entries(
    request: Request,
    include_archived: bool = False,
    kind: Kind | None = None,
    identity: Identity = Depends(require_identity),
):
    store, cipher = secure_store(request, identity)
    with store.lock:
        scope_ids = {project["id"] for project in visible_projects(request, identity, store)}
        items = visible_entries(
            store.list_custody(), cipher, identity, scope_ids=scope_ids, include_archived=include_archived, kind=kind,
        )
    return {"items": items}


class EntryGrant(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: uuid.UUID
    private_key: bool = False


def catalog_scopes(store) -> dict[str, str]:
    """Native Material scopes an access administrator may manage, by id."""
    scopes = {project["id"]: project["name"] for project in store.list_custody_projects()}
    scopes.setdefault(str(DEFAULT_ENTRY_SCOPE), "Credenciales")
    return scopes


@router.get("/catalog")
def access_catalog(
    request: Request, include_archived: bool = False, identity: Identity = Depends(require_full_control_read),
):
    """Names and usage permissions of every entry, never values or notes.

    Full-control people and applications use it to decide which application
    may use which entry, including granting access to themselves.
    """
    store, cipher = secure_store(request, identity)
    with store.lock:
        scopes = catalog_scopes(store)
        items = []
        for entry in store.list_custody():
            if entry["library_id"] not in scopes:
                continue
            try:
                payload = unseal(cipher, entry)
            except CustodyError as error:
                raise HTTPException(503, str(error)) from None
            if not include_archived and payload.get("catalog_status") == "archived":
                continue
            items.append({
                "id": entry["id"], "scope_id": entry["library_id"], "project": scopes[entry["library_id"]],
                "name": payload["name"], "kind": payload["kind"], "services": payload.get("services", []),
                "catalog_status": payload.get("catalog_status", "active"),
                "has_private_key": bool(payload["private_key"]),
                "api_clients": payload["api_clients"],
                "api_private_key_clients": payload["api_private_key_clients"],
            })
        clients = [{"id": client["id"], "name": client["name"]} for client in active_api_clients(store)]
    return {"items": sorted(items, key=lambda item: item["name"].casefold()), "clients": clients}


def change_grant(
    scope_id: uuid.UUID, entry_id: uuid.UUID, client_id: str, request: Request, identity: Identity,
    *, grant: bool, private_key: bool = False,
) -> dict:
    store, cipher = secure_store(request, identity)
    with store.lock:
        if str(scope_id) not in catalog_scopes(store):
            raise HTTPException(409, "Los permisos de este material antiguo solo los cambia una persona desde su biblioteca")
        entry, payload = read_entry(store, cipher, scope_id, entry_id)
        client = next((item for item in active_api_clients(store) if item["id"] == client_id), None)
        if grant and not client:
            raise HTTPException(422, "Selecciona un cliente API activo")
        if private_key and not payload["private_key"]:
            raise HTTPException(422, "Esta entrada no tiene clave privada")
        clients = set(payload["api_clients"])
        private_clients = set(payload["api_private_key_clients"])
        if grant:
            # Making the client eligible in the project first keeps stale sibling grants cleared.
            allow_entry_clients(store, cipher, str(scope_id), {client_id}, identity)
            clients.add(client_id)
            if private_key:
                private_clients.add(client_id)
            else:
                private_clients.discard(client_id)
        else:
            clients.discard(client_id)
            private_clients.discard(client_id)
        payload["api_clients"], payload["api_private_key_clients"] = sorted(clients), sorted(private_clients)
        entry = store.write_custody(
            str(entry_id), str(scope_id), identity.actor, "custody.access", lambda header: seal(cipher, header, payload),
        )
        store.record_system_operation(
            "custody.grant" if grant else "custody.grant_removed", identity.actor,
            {"id": str(entry_id), "name": payload["name"], "client_id": client_id,
             "client": client["name"] if client else None, "private_key": private_key},
        )
    verb = "puede usar" if grant else "ya no puede usar"
    who = client["name"] if client else client_id
    return {
        "entry": {"id": entry["id"], "scope_id": entry["library_id"], "name": payload["name"],
                  "api_clients": payload["api_clients"], "api_private_key_clients": payload["api_private_key_clients"]},
        "message": f"{who} {verb} «{payload['name']}».",
    }


@router.post("/{scope_id}/{entry_id}/grants")
def grant_entry(
    scope_id: uuid.UUID, entry_id: uuid.UUID, body: EntryGrant, request: Request,
    identity: Identity = Depends(require_token_operator),
):
    return change_grant(scope_id, entry_id, str(body.client_id), request, identity, grant=True, private_key=body.private_key)


@router.delete("/{scope_id}/{entry_id}/grants/{client_id}")
def revoke_entry_grant(
    scope_id: uuid.UUID, entry_id: uuid.UUID, client_id: uuid.UUID, request: Request,
    identity: Identity = Depends(require_token_operator),
):
    return change_grant(scope_id, entry_id, str(client_id), request, identity, grant=False)


@router.post("/entries", status_code=201)
def create_catalog_entry(
    body: EntryWrite, request: Request, identity: Identity = Depends(require_token_operator),
):
    return write_entry(DEFAULT_ENTRY_SCOPE, uuid.uuid4(), body, request, identity, rotate=False, by_entry=True)


@router.post("/projects", status_code=201)
def create_project(
    body: ProjectWrite, request: Request, identity: Identity = Depends(require_token_operator),
):
    return save_project(uuid.uuid4(), body, request, identity, create=True)


@router.put("/projects/{project_id}")
def update_project(
    project_id: uuid.UUID, body: ProjectWrite, request: Request,
    identity: Identity = Depends(require_token_operator),
):
    return save_project(project_id, body, request, identity, create=False)


def save_project(project_id: uuid.UUID, body: ProjectWrite, request: Request, identity: Identity, *, create: bool):
    store, cipher = secure_store(request, identity)
    with store.lock:
        existing = store.get_custody_project(str(project_id))
        clients = {str(client) for client in body.api_clients}
        active_clients = {client["id"] for client in active_api_clients(store)}
        if not clients <= active_clients:
            raise HTTPException(422, "Selecciona clientes API activos")
        if not create and not existing:
            raise HTTPException(404, "Proyecto no encontrado")
        if create and identity.identity_type == "api":
            # An application that creates a project must be able to see and use it afterwards.
            clients.add(identity.api_client_id)
        if existing:
            clear_scope_grants(store, cipher, str(project_id), set(existing["api_clients"]) - clients, identity.actor)
        project = store.write_custody_project(str(project_id), body.name, sorted(clients), identity.actor, create=create)
    return public_project(project, identity)


def clear_scope_grants(store, cipher, scope_id: str, clients: set[str], actor: str) -> None:
    if not clients:
        return
    updates = []
    for entry in store.list_custody(scope_id):
        try:
            payload = unseal(cipher, entry)
        except CustodyError as error:
            raise HTTPException(503, str(error)) from None
        fields = ("api_clients", "api_private_key_clients")
        if any(clients.intersection(payload[field]) for field in fields):
            for field in fields:
                payload[field] = sorted(set(payload[field]) - clients)
            updates.append((entry["id"], payload))
    for entry_id, payload in updates:
        store.write_custody(entry_id, scope_id, actor, "custody.access", lambda header: seal(cipher, header, payload))


def allow_entry_clients(store, cipher, scope_id: str, clients: set[str], identity: Identity) -> None:
    project = store.get_custody_project(scope_id)
    if not project:
        store.write_custody_project(scope_id, "Credenciales", sorted(clients), identity.actor, create=True)
        return
    current = set(project["api_clients"])
    added = clients - current
    if added:
        # Making a client eligible for this entry must not revive stale grants on its siblings.
        clear_scope_grants(store, cipher, scope_id, added, identity.actor)
        store.write_custody_project(scope_id, project["name"], sorted(current | added), identity.actor, create=False)


@router.get("/{scope_id}/clients")
def list_entry_clients(
    scope_id: uuid.UUID, request: Request, identity: Identity = Depends(require_human_full_control_read),
):
    store, _, clients = context(request, identity, scope_id)
    return {"items": [
        {"id": client["id"], "name": client["name"]}
        for client in active_api_clients(store) if client["id"] in clients
    ]}


@router.get("/{scope_id}/{entry_id}/clients")
def list_clients_for_entry(
    scope_id: uuid.UUID, entry_id: uuid.UUID, request: Request,
    identity: Identity = Depends(require_human_full_control_read),
):
    with services(request).store.lock:
        store, cipher, eligible = context(request, identity, scope_id)
        read_entry(store, cipher, scope_id, entry_id)
        native = store.get_custody_project(str(scope_id)) is not None
        return {"items": [
            {"id": client["id"], "name": client["name"]}
            for client in active_api_clients(store) if native or client["id"] in eligible
        ]}


def read_entry(store, cipher, scope_id: uuid.UUID, entry_id: uuid.UUID):
    entry = store.get_custody(str(entry_id))
    if not entry or entry["library_id"] != str(scope_id):
        raise HTTPException(404, "Entrada no encontrada")
    try:
        return entry, unseal(cipher, entry)
    except CustodyError as error:
        raise HTTPException(503, str(error)) from None


def may_read(identity: Identity, payload: dict) -> bool:
    if identity.identity_type == "person":
        return identity.role == ROLE_FULL_CONTROL
    return identity.api_client_id in payload["api_clients"]


def allows_text_preview(payload: dict) -> bool:
    try:
        text = decode_value(payload.get("display_value", payload["value"])).decode("utf-8")
    except (CustodyError, UnicodeDecodeError):
        return False
    # Keep binary data and terminal control codes out of the text viewer.
    return not any(ord(char) < 32 and char not in "\t\r\n" or 127 <= ord(char) <= 159 for char in text)


def metadata(entry: dict, payload: dict, identity: Identity, *, details: bool = False) -> dict:
    public = {
        "id": entry["id"],
        "name": payload["name"],
        "kind": payload["kind"],
        "scope_id": entry["library_id"],
        "services": payload.get("services", []),
        "filename": payload.get("filename"),
        "text_preview": allows_text_preview(payload),
        "catalog_status": payload.get("catalog_status", "active"),
        "updated_at": entry["version"]["timestamp"],
        "has_private_key": bool(payload["private_key"]),
        "certificate": payload["certificate"],
    }
    if details:
        public["notes"] = payload.get("notes") or None
        public["username"] = payload.get("username") or None
        public["url"] = payload.get("url") or None
    if identity.identity_type == "person":
        public["api_clients"] = payload["api_clients"]
        public["review_note"] = payload.get("review_note")
        public["api_private_key_clients"] = payload["api_private_key_clients"]
    return public


def grants(eligible_clients: set[str], body: EntryWrite | EntryAccess, has_private_key: bool) -> dict:
    clients = {str(client) for client in body.api_clients}
    private_key_clients = {str(client) for client in body.api_private_key_clients}
    if not clients <= eligible_clients:
        raise HTTPException(422, "Los clientes API necesitan permiso en el proyecto")
    if not private_key_clients <= clients or (private_key_clients and not has_private_key):
        raise HTTPException(422, "El permiso de clave privada requiere acceso a la entrada y una clave")
    return {"api_clients": sorted(clients), "api_private_key_clients": sorted(private_key_clients)}


def visible_entries(
    entries, cipher, identity: Identity, *, scope_ids: set[str] | None = None, include_archived: bool = False,
    kind: Kind | None = None,
) -> list[dict]:
    items = []
    for entry in entries:
        if scope_ids is not None and entry["library_id"] not in scope_ids:
            continue
        try:
            payload = unseal(cipher, entry)
        except CustodyError as error:
            raise HTTPException(503, str(error)) from None
        if kind is not None and payload.get("kind") != kind:
            continue
        if may_read(identity, payload) and (include_archived or payload.get("catalog_status") != "archived"):
            items.append(metadata(entry, payload, identity))
    return sorted(items, key=lambda item: item["name"].casefold())


@router.get("/{scope_id}")
def list_entries(
    scope_id: uuid.UUID,
    request: Request,
    include_archived: bool = True,
    identity: Identity = Depends(require_identity),
):
    with services(request).store.lock:
        store, cipher, _ = context(request, identity, scope_id)
        return {"items": visible_entries(store.list_custody(str(scope_id)), cipher, identity, include_archived=include_archived)}


@router.post("/{scope_id}", status_code=201)
def create_entry(
    scope_id: uuid.UUID, body: EntryWrite, request: Request,
    identity: Identity = Depends(require_token_operator),
):
    return write_entry(scope_id, uuid.uuid4(), body, request, identity, rotate=False)


@router.put("/{scope_id}/{entry_id}")
def rotate_entry(
    scope_id: uuid.UUID, entry_id: uuid.UUID, body: EntryWrite, request: Request,
    identity: Identity = Depends(require_token_operator),
):
    return write_entry(scope_id, entry_id, body, request, identity, rotate=True)


def write_entry(
    scope_id: uuid.UUID, entry_id: uuid.UUID, body: EntryWrite, request: Request,
    identity: Identity, *, rotate: bool, by_entry: bool = False,
):
    value = body.value.get_secret_value()
    private_key = body.private_key.get_secret_value() if body.private_key is not None else None
    certificate = validate_value_parts(body.kind, value, private_key)
    with services(request).store.lock:
        if by_entry:
            store, cipher = secure_store(request, identity)
            eligible_clients = {client["id"] for client in active_api_clients(store)}
        else:
            store, cipher, eligible_clients = write_context(request, identity, scope_id)
        previous = {}
        if rotate:
            _, previous = read_entry(store, cipher, scope_id, entry_id)
        elif not by_entry and store.get_custody_project(str(scope_id)) is None:
            raise HTTPException(409, "Las nuevas entradas requieren un proyecto")
        creator = identity.api_client_id if identity.identity_type == "api" and not rotate else None
        if creator:
            # The application that creates an entry can use it; otherwise it could never read it back.
            body = body.model_copy(update={"api_clients": [*body.api_clients, uuid.UUID(creator)]})
            if private_key is not None:
                body = body.model_copy(update={"api_private_key_clients": [*body.api_private_key_clients, uuid.UUID(creator)]})
            if not by_entry and creator not in eligible_clients:
                allow_entry_clients(store, cipher, str(scope_id), {creator}, identity)
                eligible_clients = eligible_clients | {creator}
        if rotate and "api_clients" not in body.model_fields_set:
            # Rotating without naming the clients keeps who may use the entry.
            access = {"api_clients": previous.get("api_clients", []),
                      "api_private_key_clients": previous.get("api_private_key_clients", []) if private_key else []}
        else:
            access = grants(eligible_clients, body, bool(private_key))
        payload = {
            "name": body.name,
            "kind": body.kind,
            "services": body.services if "services" in body.model_fields_set else previous.get("services", []),
            "filename": body.filename if "filename" in body.model_fields_set else previous.get("filename"),
            "username": body.username if "username" in body.model_fields_set else previous.get("username"),
            "url": body.url if "url" in body.model_fields_set else previous.get("url"),
            "notes": body.notes if "notes" in body.model_fields_set else previous.get("notes"),
            "catalog_status": body.catalog_status if "catalog_status" in body.model_fields_set else previous.get("catalog_status", "active"),
            "review_note": body.review_note if "review_note" in body.model_fields_set else previous.get("review_note"),
            "value": value,
            "private_key": private_key,
            "certificate": certificate,
            **access,
        }
        if by_entry:
            allow_entry_clients(store, cipher, str(scope_id), set(payload["api_clients"]), identity)
        entry = store.write_custody(
            str(entry_id), str(scope_id), identity.actor,
            "custody.rotate" if rotate else "custody.create", lambda header: seal(cipher, header, payload),
        )
        return metadata(entry, payload, identity, details=True)


def validate_value_parts(kind: Kind, value: str, private_key: str | None) -> dict | None:
    try:
        decoded = decode_value(value)
        if kind == "certificate":
            return describe_certificate(decoded, decode_value(private_key) if private_key is not None else None)
        if private_key is not None:
            raise CustodyError("El campo de clave privada se reserva para certificados")
    except CustodyError as error:
        raise HTTPException(422, str(error)) from None
    return None


@router.patch("/{scope_id}/{entry_id}/details")
def update_details(
    scope_id: uuid.UUID, entry_id: uuid.UUID, body: EntryUpdate, request: Request,
    identity: Identity = Depends(require_token_operator),
):
    with services(request).store.lock:
        store, cipher, _ = write_context(request, identity, scope_id)
        _, payload = read_entry(store, cipher, scope_id, entry_id)
        details = body.model_dump(exclude_unset=True, exclude={"kind"})
        if body.kind is not None and body.kind != payload["kind"]:
            if "certificate" in {body.kind, payload["kind"]}:
                raise HTTPException(422, "Importa los certificados desde su propia sección")
            details["kind"] = body.kind
        payload.update(details)
        entry = store.write_custody(
            str(entry_id), str(scope_id), identity.actor,
            "custody.details", lambda header: seal(cipher, header, payload),
        )
        return metadata(entry, payload, identity, details=True)


@router.put("/{scope_id}/{entry_id}/value")
def update_value(
    scope_id: uuid.UUID, entry_id: uuid.UUID, body: EntryValue, request: Request,
    identity: Identity = Depends(require_token_operator),
):
    with services(request).store.lock:
        store, cipher, _ = write_context(request, identity, scope_id)
        _, payload = read_entry(store, cipher, scope_id, entry_id)
        value = body.value.get_secret_value()
        private_key = payload["private_key"]
        if "private_key" in body.model_fields_set:
            private_key = body.private_key.get_secret_value() if body.private_key is not None else None
        certificate = validate_value_parts(payload["kind"], value, private_key)
        payload.update(value=value, private_key=private_key, certificate=certificate)
        payload.pop("display_value", None)
        if "filename" in body.model_fields_set:
            payload["filename"] = body.filename
        if private_key is None:
            payload["api_private_key_clients"] = []
        entry = store.write_custody(
            str(entry_id), str(scope_id), identity.actor,
            "custody.rotate", lambda header: seal(cipher, header, payload),
        )
        return metadata(entry, payload, identity)


@router.put("/{scope_id}/{entry_id}/access")
def update_access(
    scope_id: uuid.UUID, entry_id: uuid.UUID, body: EntryAccess, request: Request,
    identity: Identity = Depends(require_token_operator),
):
    return save_entry_access(scope_id, entry_id, body, request, identity, by_entry=False)


@router.patch("/{scope_id}/{entry_id}/access")
def edit_entry_permissions(
    scope_id: uuid.UUID, entry_id: uuid.UUID, body: EntryAccess, request: Request,
    identity: Identity = Depends(require_token_operator),
):
    return save_entry_access(scope_id, entry_id, body, request, identity, by_entry=True)


def save_entry_access(
    scope_id: uuid.UUID, entry_id: uuid.UUID, body: EntryAccess, request: Request,
    identity: Identity, *, by_entry: bool,
):
    with services(request).store.lock:
        store, cipher, eligible_clients = write_context(request, identity, scope_id)
        _, payload = read_entry(store, cipher, scope_id, entry_id)
        native = by_entry and store.get_custody_project(str(scope_id)) is not None
        if native:
            eligible_clients = {client["id"] for client in active_api_clients(store)}
        access = grants(eligible_clients, body, bool(payload["private_key"]))
        if native:
            allow_entry_clients(store, cipher, str(scope_id), set(access["api_clients"]), identity)
        payload.update(access)
        entry = store.write_custody(
            str(entry_id), str(scope_id), identity.actor,
            "custody.access", lambda header: seal(cipher, header, payload),
        )
        return metadata(entry, payload, identity)


@router.get("/{scope_id}/{entry_id}")
def get_entry(
    scope_id: uuid.UUID, entry_id: uuid.UUID, request: Request,
    identity: Identity = Depends(require_identity), include_notes: bool = True,
):
    with services(request).store.lock:
        store, cipher, _ = context(request, identity, scope_id)
        entry, payload = read_entry(store, cipher, scope_id, entry_id)
        if not may_read(identity, payload):
            raise HTTPException(404, "Entrada no encontrada")
        return {
            **metadata(entry, payload, identity, details=include_notes),
            "has_username": bool(payload.get("username")),
            "has_url": bool(payload.get("url")),
        }


@router.post("/{scope_id}/{entry_id}/use")
def use_entry(
    scope_id: uuid.UUID, entry_id: uuid.UUID, request: Request,
    part: Literal["value", "private_key", "username", "url"] = "value",
    representation: Literal["original", "usable"] = "original",
    identity: Identity = Depends(require_mutation),
):
    with services(request).store.lock:
        store, cipher, _ = context(request, identity, scope_id)
        _, payload = read_entry(store, cipher, scope_id, entry_id)
        allowed = may_read(identity, payload)
        if part == "private_key" and identity.identity_type == "api":
            allowed = allowed and identity.api_client_id in payload["api_private_key_clients"]
        content = payload.get(part)
        if not allowed or not content:
            store.record_system_operation(
                "custody.use_denied", identity.actor,
                {"id": str(entry_id), "part": part, "client_id": identity.api_client_id},
            )
            raise HTTPException(404, "Entrada no encontrada")
        store.record_system_operation(
            "custody.use", identity.actor,
            {"id": str(entry_id), "part": part, "representation": representation, "client_id": identity.api_client_id},
        )
        if part in {"username", "url"}:
            value = content.encode("utf-8")
        else:
            value = decode_value(
                payload.get("display_value", content) if representation == "usable" and part == "value" else content
            )
    return Response(
        content=value, media_type="application/octet-stream",
        headers={"Content-Disposition": "attachment", "Cache-Control": "no-store"},
    )


@router.delete("/{scope_id}/{entry_id}", status_code=204)
def delete_entry(
    scope_id: uuid.UUID, entry_id: uuid.UUID, request: Request,
    identity: Identity = Depends(require_token_operator),
):
    with services(request).store.lock:
        store, cipher, _ = write_context(request, identity, scope_id)
        read_entry(store, cipher, scope_id, entry_id)
        store.write_custody(str(entry_id), str(scope_id), identity.actor, "custody.delete", None)
    return Response(status_code=204)


ROTATION_NOTE_PREFIX = "Última rotación:"


def token_entry_name(client: dict) -> str:
    return f"RTFM — token API de {client['name']}"[:160]


def require_token_entry(request: Request, identity: Identity, scope_id: str, entry_id: str) -> dict:
    """Validate a Material entry chosen to hold an API client's token."""
    store, cipher = secure_store(request, identity)
    with store.lock:
        entry, payload = read_entry(store, cipher, uuid.UUID(scope_id), uuid.UUID(entry_id))
    if payload["kind"] != "token":
        raise HTTPException(422, "La entrada vinculada debe ser de tipo token")
    return {"scope_id": entry["library_id"], "entry_id": entry["id"], "name": payload["name"]}


def store_rotated_token(
    request: Request, identity: Identity, client: dict, token: str, previous_until: str | None,
) -> dict:
    """Seal a freshly rotated API token in Material, readable only by its own client.

    The entry linked to the client is updated in place; without a usable link a
    new catalog entry is created. The caller never receives the stored value.
    """
    store, cipher = secure_store(request, identity)
    client_id = str(client["id"])
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    grace = (
        f" El token anterior funciona hasta {previous_until.replace('T', ' ')[:16]} UTC."
        if previous_until else " El token anterior dejó de funcionar al rotar."
    )
    note = f"{ROTATION_NOTE_PREFIX} {stamp} por {identity.actor}.{grace}"
    encoded = base64.b64encode(token.encode()).decode("ascii")
    with store.lock:
        link = client.get("material_entry") or {}
        entry = payload = None
        if link.get("scope_id") and link.get("entry_id"):
            try:
                entry, payload = read_entry(store, cipher, uuid.UUID(link["scope_id"]), uuid.UUID(link["entry_id"]))
            except (HTTPException, ValueError):
                entry = payload = None
            if payload is not None and payload["kind"] != "token":
                entry = payload = None
        created = entry is None
        if created:
            scope_id, entry_id = str(DEFAULT_ENTRY_SCOPE), str(uuid.uuid4())
            payload = {
                "name": token_entry_name(client), "kind": "token", "services": ["RTFM"],
                "filename": None, "username": None, "url": None, "notes": None,
                "catalog_status": "active", "review_note": None, "private_key": None,
                "certificate": None, "api_clients": [], "api_private_key_clients": [],
            }
        else:
            scope_id, entry_id = entry["library_id"], entry["id"]
        kept = [line for line in str(payload.get("notes") or "").splitlines()
                if not line.startswith(ROTATION_NOTE_PREFIX)]
        payload["notes"] = "\n".join([note, *kept]).strip()[:4000]
        payload["value"] = encoded
        payload["api_clients"] = sorted(set(payload.get("api_clients") or []) | {client_id})
        # The owning client must be eligible in the project before it can use the entry.
        if store.get_custody_project(scope_id) is not None or scope_id == str(DEFAULT_ENTRY_SCOPE):
            allow_entry_clients(store, cipher, scope_id, {client_id}, identity)
        store.write_custody(
            entry_id, scope_id, identity.actor,
            "custody.create" if created else "custody.rotate", lambda header: seal(cipher, header, payload),
        )
    return {"scope_id": scope_id, "entry_id": entry_id, "name": payload["name"], "created": created}
