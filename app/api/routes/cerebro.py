"""Cerebro: the documentation graph built from links between documents."""

from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException, Request

from ...auth import Identity
from ...custody import CustodyError, unseal
from ..dependencies import document_effective_role, require_identity, services
from .custody import may_read, secure_store


router = APIRouter(prefix="/cerebro", tags=["cerebro"])

UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
DOCUMENT_LINK = re.compile(rf"/documents/({UUID})")
MATERIAL_LINK = re.compile(rf"/custody/({UUID})/({UUID})")


def readable_material(request: Request, identity: Identity) -> dict[str, dict[str, str]] | None:
    """Names of the Material entries this identity may use, or None when Material is unavailable."""
    try:
        store, cipher = secure_store(request, identity)
    except HTTPException:
        return None
    names = {}
    for entry in store.list_custody():
        if entry.get("status") != "active":
            continue
        try:
            payload = unseal(cipher, entry)
        except CustodyError:
            continue
        if may_read(identity, payload) and payload.get("catalog_status") != "archived":
            names[entry["id"]] = {"name": payload["name"], "scope_id": entry["library_id"]}
    return names


@router.get("")
def graph(request: Request, identity: Identity = Depends(require_identity)) -> dict:
    """Active documents the identity can read, the links between them and the Material they cite.

    Links to documents or entries the identity cannot read are left out, so the
    graph never reveals that they exist.
    """
    store = services(request).store
    documents = [
        meta for meta in store.list_documents(status="active")
        if document_effective_role(request, identity, meta) is not None
    ]
    visible = {meta["id"] for meta in documents}
    material = readable_material(request, identity)
    links: set[tuple[str, str]] = set()
    citations: dict[str, set[str]] = {}
    for meta in documents:
        record = store.get_document(meta["id"], include_deleted=False) or {}
        content = record.get("content") or ""
        for target in DOCUMENT_LINK.findall(content):
            target = target.lower()
            if target in visible and target != meta["id"]:
                links.add((meta["id"], target))
        if material:
            for _, entry_id in MATERIAL_LINK.findall(content):
                if entry_id.lower() in material:
                    citations.setdefault(entry_id.lower(), set()).add(meta["id"])
    library_ids = {meta.get("library_id") for meta in documents}
    libraries = []
    for library_id in sorted(filter(None, library_ids)):
        library = store.get_library(library_id)
        if library:
            libraries.append({"id": library["id"], "name": library["name"], "color": library.get("color")})
    return {
        "libraries": sorted(libraries, key=lambda item: str(item["name"]).casefold()),
        "documents": [
            {
                "id": meta["id"], "title": meta.get("title", ""), "library_id": meta.get("library_id"),
                "tags": meta.get("tags", []), "updated_at": meta.get("updated_at"),
            }
            for meta in documents
        ],
        "links": [{"source": source, "target": target} for source, target in sorted(links)],
        "material": [
            {**material[entry_id], "id": entry_id, "documents": sorted(users)}
            for entry_id, users in sorted(citations.items(), key=lambda item: material[item[0]]["name"].casefold())
        ] if material is not None else None,
    }
