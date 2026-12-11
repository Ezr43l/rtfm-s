#!/usr/bin/env python3
"""Supply custody entries to a local command without printing or putting them in argv."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from urllib.parse import urlsplit
from uuid import UUID


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def binding(spec: str) -> tuple[str, bool, str, str]:
    match = re.fullmatch(r"([a-zA-Z_][a-zA-Z_0-9]*)(:?=)(?:rtfm-custody:|/custody/)([^/]+)/([^/#]+)(?:#(private_key|username|url))?", spec)
    if not match:
        raise ValueError("Referencia de custodia no válida")
    name, operator, scope_id, entry_id, part = match.groups()
    path = f"/api/v1/custody/{UUID(scope_id)}/{UUID(entry_id)}/use"
    return name, operator == ":=", path, f"?part={part}" if part else ""


def connection() -> tuple[str, str, urllib.request.OpenerDirector]:
    url = os.environ.get("RTFM_URL", "").rstrip("/")
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.netloc.find("@") >= 0 or (
        parsed.path or parsed.query or parsed.fragment
    ):
        raise ValueError
    token = os.environ.get("RTFM_CUSTODY_TOKEN", "")
    token_file = os.environ.get("RTFM_CUSTODY_TOKEN_FILE", "")
    if bool(token) == bool(token_file):
        raise ValueError
    if token_file:
        token = Path(token_file).read_text(encoding="utf-8").strip()
    if not re.fullmatch(r"[A-Za-z0-9._~-]+", token):
        raise ValueError
    ca_file = os.environ.get("RTFM_CA_FILE")
    tls = ssl.create_default_context(cafile=ca_file)
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=tls), NoRedirect(),
    )
    return url, token, opener


def list_projects() -> list[dict]:
    url, token, opener = connection()
    request = urllib.request.Request(
        f"{url}/api/v1/custody/projects", headers={"Authorization": f"Bearer {token}"},
    )
    with opener.open(request, timeout=15) as result:
        items = json.loads(result.read(8 * 1024 * 1024))["items"]
    return [
        {"id": str(UUID(item["id"])), "name": item["name"], "legacy": bool(item["legacy"])}
        for item in items
    ]


def list_metadata(scope_id: UUID) -> list[dict]:
    url, token, opener = connection()
    request = urllib.request.Request(
        f"{url}/api/v1/custody/{scope_id}", headers={"Authorization": f"Bearer {token}"},
    )
    with opener.open(request, timeout=15) as result:
        items = json.loads(result.read(8 * 1024 * 1024))["items"]
    metadata = []
    for item in items:
        certificate = item.get("certificate")
        metadata.append({
            "reference": f"rtfm-custody:{scope_id}/{UUID(item['id'])}",
            "name": item["name"],
            "kind": item["kind"],
            "certificate": (
                {"not_before": certificate["not_before"], "expires_at": certificate["expires_at"]}
                if certificate else None
            ),
        })
    return metadata


def serve_mcp() -> None:
    from mcp.server.fastmcp import FastMCP

    server = FastMCP("RTFM Custody")

    @server.tool()
    def list_custody_projects() -> list[dict]:
        """Discover the custody projects available to this API client."""
        try:
            return list_projects()
        except (ValueError, KeyError, TypeError, OSError):
            raise ValueError("No se pudieron consultar los proyectos de custodia.") from None

    @server.tool()
    def list_custody(library_id: UUID) -> list[dict]:
        """List authorised custody metadata and references in a custody project (library_id is its UUID)."""
        try:
            return list_metadata(library_id)
        except (ValueError, KeyError, TypeError, OSError):
            raise ValueError("No se pudieron consultar los metadatos de custodia.") from None

    server.run(transport="stdio")


def main(args: list[str]) -> int:
    if args == ["mcp"]:
        serve_mcp()
        return 0
    if args == ["projects"] or (len(args) == 2 and args[0] == "list"):
        try:
            items = list_projects() if args == ["projects"] else list_metadata(UUID(args[1]))
            print(json.dumps(items, ensure_ascii=False))
            return 0
        except (ValueError, KeyError, TypeError, OSError):
            print("No se pudieron consultar los metadatos de custodia.", file=sys.stderr)
            return 1
    usable = args[:1] == ["--usable"]
    if usable:
        args = args[1:]
    try:
        index = args.index("--")
        bindings = [binding(spec) for spec in args[:index]]
        command = args[index + 1:]
        if not bindings or not command or len({item[0] for item in bindings}) != len(bindings):
            raise ValueError
        url, token, opener = connection()
    except (ValueError, OSError):
        print(
            "Configura RTFM_URL (HTTPS) y el token del cliente. "
            "Uso: rtfm-custody.py [--usable] VARIABLE[:]=rtfm-custody:proyecto/entrada -- comando",
            file=sys.stderr,
        )
        return 2

    child_env = dict(os.environ)
    child_env.pop("RTFM_CUSTODY_TOKEN", None)
    child_env.pop("RTFM_CUSTODY_TOKEN_FILE", None)
    try:
        with tempfile.TemporaryDirectory(prefix="rtfm-use-") as directory:
            for index, (name, as_file, path, query) in enumerate(bindings):
                if usable:
                    query += ("&" if query else "?") + "representation=usable"
                request = urllib.request.Request(
                    url + path + query, method="POST", headers={"Authorization": f"Bearer {token}"},
                )
                with opener.open(request, timeout=15) as result:
                    if result.headers.get_content_type() != "application/octet-stream":
                        raise ValueError
                    content = result.read(256 * 1024 + 1)
                if not content or len(content) > 256 * 1024:
                    raise ValueError
                if as_file:
                    destination = Path(directory) / str(index)
                    with os.fdopen(os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as file:
                        file.write(content)
                    child_env[name] = str(destination)
                else:
                    if b"\0" in content:
                        raise ValueError
                    child_env[name] = content.decode("utf-8")
            return subprocess.run(command, env=child_env, check=False).returncode
    except urllib.error.HTTPError as error:
        print(f"RTFM rechazó el uso de la entrada (HTTP {error.code}).", file=sys.stderr)
    except (ValueError, OSError):
        print("No se pudo entregar la entrada al proceso. Para valores binarios usa :=.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
