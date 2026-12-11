import base64
import os
import tempfile
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace

from starlette.requests import Request

from app.api.routes.cerebro import graph
from app.auth import Identity
from app.custody import custody_cipher, seal
from app.permissions import LIBRARY_ACCESS_RESTRICTED, ROLE_FULL_CONTROL, ROLE_READER
from app.storage import DocumentStore


class CerebroGraphTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.store = DocumentStore(Path(directory.name), "atlas", 90)
        self.key = base64.b64encode(os.urandom(32)).decode()
        self.cipher = custody_cipher(self.key)
        self.client_id = str(uuid.uuid4())

        open_library = self.store.create_library("Operación", "person:admin")
        private = self.store.create_library("Privada", "person:admin")
        self.store.update_library_permissions(private["id"], "person:admin", LIBRARY_ACCESS_RESTRICTED, [])
        self.project = str(uuid.uuid4())
        self.store.write_custody_project(self.project, "Servicios", [self.client_id], "person:admin", create=True)
        self.granted = self.material("Token de publicación", [self.client_id])
        self.hidden = self.material("Clave reservada", [])

        self.c = self.store.create("Clave de la sala", "Solo personas.", "admin", library_id=private["id"])["meta"]
        self.b = self.store.create("Red y direcciones", "Sin enlaces salientes.", "admin", library_id=open_library["id"])["meta"]
        content = (
            f"Ver [red](/documents/{self.b['id']}), [privado](/documents/{self.c['id']}), "
            f"[inexistente](/documents/{uuid.uuid4()}), "
            f"[token](/custody/{self.project}/{self.granted}) y [clave](/custody/{self.project}/{self.hidden})."
        )
        self.a = self.store.create("Publicar una versión", content, "admin", library_id=open_library["id"], tags=["manual"])["meta"]
        self.orphan = self.store.create("Notas sueltas", "Nada enlazado.", "admin", library_id=open_library["id"])["meta"]

    def material(self, name: str, clients: list[str]) -> str:
        entry_id = str(uuid.uuid4())
        payload = {
            "name": name, "kind": "token", "services": [], "filename": None, "username": None, "url": None,
            "notes": None, "catalog_status": "active", "review_note": None,
            "value": base64.b64encode(b"valor-sintetico").decode(), "private_key": None, "certificate": None,
            "api_clients": clients, "api_private_key_clients": [],
        }
        self.store.write_custody(entry_id, self.project, "person:admin", "custody.create",
                                 lambda header: seal(self.cipher, header, payload))
        return entry_id

    def request(self, scheme: str = "https") -> Request:
        settings = SimpleNamespace(session_cookie_secure=True, custody_key=self.key)
        app = SimpleNamespace(state=SimpleNamespace(services=SimpleNamespace(settings=settings, store=self.store)))
        return Request({"type": "http", "scheme": scheme, "server": ("rtfm.example.com", 443),
                        "headers": [], "app": app, "path": "/"})

    def test_application_sees_only_readable_documents_links_and_material(self) -> None:
        reader = Identity("api:Lector", "", 0, method="api_token", role=ROLE_READER,
                          identity_type="api", api_client_id=self.client_id)
        result = graph(self.request(), identity=reader)

        titles = {item["title"] for item in result["documents"]}
        self.assertEqual(titles, {"Publicar una versión", "Red y direcciones", "Notas sueltas"})
        self.assertEqual(result["links"], [{"source": self.a["id"], "target": self.b["id"]}])
        self.assertEqual(result["material"], [{"id": self.granted, "name": "Token de publicación", "scope_id": self.project, "documents": [self.a["id"]]}])
        self.assertEqual([item["name"] for item in result["libraries"]], ["Operación"])
        self.assertNotIn("content", result["documents"][0])

    def test_full_control_person_sees_restricted_links_and_all_cited_material(self) -> None:
        owner = Identity("person:admin", "", 0, user_id=str(uuid.uuid4()), role=ROLE_FULL_CONTROL)
        result = graph(self.request(), identity=owner)

        links = {(item["source"], item["target"]) for item in result["links"]}
        self.assertEqual(links, {(self.a["id"], self.b["id"]), (self.a["id"], self.c["id"])})
        self.assertEqual({item["name"] for item in result["material"]}, {"Token de publicación", "Clave reservada"})
        self.assertEqual(len(result["libraries"]), 2)

    def test_material_is_omitted_without_https(self) -> None:
        owner = Identity("person:admin", "", 0, user_id=str(uuid.uuid4()), role=ROLE_FULL_CONTROL)
        result = graph(self.request("http"), identity=owner)
        self.assertIsNone(result["material"])
        self.assertEqual(len(result["documents"]), 4)


if __name__ == "__main__":
    unittest.main()
