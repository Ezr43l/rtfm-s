from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status

from ...accounts import normalize_display_name, normalize_username
from ...auth import Identity
from ..admin import confirm_admin, confirm_operator
from ..dependencies import (
    require_full_control_read,
    require_human_full_control,
    require_human_full_control_read,
    require_token_operator,
    services,
)
from .custody import require_token_entry, store_rotated_token
from ..schemas import (
    ApiClientCreate,
    ApiClientTokenAction,
    ApiClientUpdate,
    UserAccessUpdate,
    UserCreate,
    UserPasswordReset,
)


router = APIRouter(prefix="/users", tags=["users and API access"])

# A rotated token keeps working this long so its application can fetch the new one from Material.
ROTATION_GRACE_SECONDS = 30 * 60
API_OPERATOR_FIELDS = {"status", "current_password", "otp"}


def expires_value(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    if value <= datetime.now(timezone.utc):
        raise ValueError("La caducidad del acceso API debe estar en el futuro")
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


@router.get("")
def list_users(request: Request, _: Identity = Depends(require_human_full_control_read)) -> dict:
    return {"items": services(request).store.list_users()}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_user(payload: UserCreate, request: Request, identity: Identity = Depends(require_human_full_control)) -> dict:
    container = services(request)
    confirm_admin(request, identity, payload)
    try:
        username = normalize_username(payload.username)
        display_name = normalize_display_name(payload.display_name)
        container.account_security.validate_password(payload.password, username)
        return container.store.create_user(
            username,
            display_name,
            container.account_security.hash_password(payload.password),
            payload.role,
            identity.actor,
        )
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.patch("/{user_id}")
def update_user_access(
    user_id: str,
    payload: UserAccessUpdate,
    request: Request,
    identity: Identity = Depends(require_human_full_control),
) -> dict:
    confirm_admin(request, identity, payload)
    if payload.username is None and payload.display_name is None and payload.role is None and payload.status is None:
        raise HTTPException(status_code=422, detail="No se ha indicado ningun cambio")
    try:
        username = normalize_username(payload.username) if payload.username is not None else None
        display_name = normalize_display_name(payload.display_name) if payload.display_name is not None else None
        return services(request).store.update_user_access(
            user_id,
            identity.actor,
            username=username,
            display_name=display_name,
            role=payload.role,
            status=payload.status,
        )
    except ValueError as error:
        message = str(error)
        raise HTTPException(status_code=404 if "no existe" in message else 409, detail=message) from error


@router.post("/{user_id}/reset-password")
def reset_user_password(
    user_id: str,
    payload: UserPasswordReset,
    request: Request,
    identity: Identity = Depends(require_human_full_control),
) -> dict:
    container = services(request)
    confirm_admin(request, identity, payload)
    user = container.store.get_user(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="La cuenta no existe")
    try:
        container.account_security.validate_password(payload.new_password, str(user.get("username", "")))
        return container.store.reset_user_password(
            user_id,
            identity.actor,
            container.account_security.hash_password(payload.new_password),
        )
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.get("/api-clients")
def list_api_clients(request: Request, _: Identity = Depends(require_full_control_read)) -> dict:
    return {"items": services(request).store.list_api_clients()}


@router.post("/api-clients", status_code=status.HTTP_201_CREATED)
def create_api_client(
    payload: ApiClientCreate,
    request: Request,
    identity: Identity = Depends(require_human_full_control),
) -> dict:
    container = services(request)
    confirm_admin(request, identity, payload)
    client_id = str(uuid.uuid4())
    token, token_hash, token_prefix = container.account_security.generate_api_token(client_id)
    try:
        item = container.store.create_api_client(
            client_id,
            payload.name,
            payload.description,
            payload.role,
            token_hash,
            token_prefix,
            expires_value(payload.expires_at),
            identity.actor,
        )
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    return {"item": item, "token": token}


@router.patch("/api-clients/{client_id}")
def update_api_client(
    client_id: str,
    payload: ApiClientUpdate,
    request: Request,
    identity: Identity = Depends(require_token_operator),
) -> dict:
    supplied = payload.model_fields_set
    if identity.identity_type == "api" and (supplied - API_OPERATOR_FIELDS or payload.status != "disabled"):
        # Applications may only switch tokens off; roles, names and reactivation stay with people.
        raise HTTPException(status_code=403, detail="Una aplicacion solo puede deshabilitar accesos API")
    confirm_operator(request, identity, payload)
    material_entry = None
    if "material_entry" in supplied and payload.material_entry is not None:
        link = require_token_entry(
            request, identity, str(payload.material_entry.scope_id), str(payload.material_entry.entry_id)
        )
        material_entry = {"scope_id": link["scope_id"], "entry_id": link["entry_id"]}
    try:
        return services(request).store.update_api_client(
            client_id,
            identity.actor,
            name=payload.name,
            description=payload.description,
            role=payload.role,
            status=payload.status,
            expires_at=expires_value(payload.expires_at),
            expires_at_supplied="expires_at" in supplied,
            material_entry=material_entry,
            material_entry_supplied="material_entry" in supplied,
        )
    except ValueError as error:
        message = str(error)
        raise HTTPException(status_code=404 if "no existe" in message else 409, detail=message) from error


@router.post("/api-clients/{client_id}/rotate")
def rotate_api_client(
    client_id: str,
    payload: ApiClientTokenAction,
    request: Request,
    identity: Identity = Depends(require_token_operator),
) -> dict:
    container = services(request)
    confirm_operator(request, identity, payload)
    store = container.store
    with store.lock:
        client = store.get_api_client(client_id)
        if not client:
            raise HTTPException(status_code=404, detail="El acceso API no existe")
        person = identity.identity_type == "person"
        if not person and client.get("status") != "active":
            raise HTTPException(status_code=409, detail="Solo una persona puede reactivar un acceso que no está activo")
        grace = ROTATION_GRACE_SECONDS if client.get("status") == "active" and client.get("token_hash") else 0
        token, token_hash, token_prefix = container.account_security.generate_api_token(client_id)
        previous_until = None
        if grace:
            previous_until = (datetime.now(timezone.utc) + timedelta(seconds=grace)).isoformat().replace("+00:00", "Z")
        # Material first: if the new token cannot be stored, the current one is left untouched.
        material = store_rotated_token(request, identity, client, token, previous_until)
        try:
            item = store.rotate_api_client_token(
                client_id, identity.actor, token_hash, token_prefix,
                grace_seconds=grace, reactivate=person,
                material_entry={"scope_id": material["scope_id"], "entry_id": material["entry_id"]},
            )
        except ValueError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
    deadline = item.get("previous_token_expires_at")
    message = (
        f"Token de {item['name']} rotado. El nuevo está en Material, en «{material['name']}». "
        + (f"El anterior funciona hasta {deadline.replace('T', ' ')[:16]} UTC." if deadline
           else "No había un token activo que mantener.")
    )
    response = {"item": item, "material": material, "previous_valid_until": deadline, "message": message}
    if person:
        response["token"] = token
    return response


@router.post("/api-clients/{client_id}/revoke")
def revoke_api_client(
    client_id: str,
    payload: ApiClientTokenAction,
    request: Request,
    identity: Identity = Depends(require_human_full_control),
) -> dict:
    confirm_admin(request, identity, payload)  # type: ignore[arg-type]
    try:
        return services(request).store.revoke_api_client(client_id, identity.actor)
    except ValueError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@router.delete("/api-clients/{client_id}")
def delete_api_client(
    client_id: str,
    request: Request,
    payload: ApiClientTokenAction | None = None,
    identity: Identity = Depends(require_token_operator),
) -> dict:
    confirm_operator(request, identity, payload or ApiClientTokenAction())
    try:
        item = services(request).store.delete_api_client(client_id, identity.actor)
    except ValueError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    return {"item": item, "message": f"Acceso API {item['name']} eliminado. Su token ha dejado de funcionar."}
