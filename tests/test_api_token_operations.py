import base64
import os
import tempfile
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace

from fastapi import HTTPException
from starlette.requests import Request

from app.accounts import AccountSecurity
from app.api.routes.custody import (
    DEFAULT_ENTRY_SCOPE,
    EntryGrant,
    access_catalog,
    grant_entry,
    read_entry,
    revoke_entry_grant,
    use_entry,
)
from app.api.routes.users import (
    delete_api_client,
    list_api_clients,
    rotate_api_client,
    update_api_client,
)
from app.api.schemas import ApiClientTokenAction, ApiClientUpdate
from app.auth import Identity
from app.custody import custody_cipher, seal
from app.permissions import ROLE_FULL_CONTROL, ROLE_READER
from app.storage import DocumentStore


class ApiTokenOperationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.security = AccountSecurity("a-long-secret-used-only-in-tests")
        self.store = DocumentStore(Path(self.directory.name), "atlas", 90)
        key = base64.b64encode(os.urandom(32)).decode()
        self.cipher = custody_cipher(key)
        settings = SimpleNamespace(session_cookie_secure=True, custody_key=key)
        services = SimpleNamespace(settings=settings, store=self.store, account_security=self.security)
        app = SimpleNamespace(state=SimpleNamespace(services=services))
        self.request = Request({
            "type": "http", "scheme": "https", "server": ("rtfm.example.com", 443),
            "headers": [], "app": app, "path": "/",
        })
        self.operator_id, self.operator_token = self.client("Operador sintético", ROLE_FULL_CONTROL)
        self.target_id, self.target_token = self.client("Recolector sintético", ROLE_READER)
        self.operator = Identity("api:Operador sintético", "", 0, method="api_token", role=ROLE_FULL_CONTROL,
                                 identity_type="api", api_client_id=self.operator_id)
        self.target = Identity("api:Recolector sintético", "", 0, method="api_token", role=ROLE_READER,
                               identity_type="api", api_client_id=self.target_id)

    def client(self, name: str, role: str) -> tuple[str, str]:
        client_id = str(uuid.uuid4())
        token, token_hash, prefix = self.security.generate_api_token(client_id)
        self.store.create_api_client(client_id, name, "", role, token_hash, prefix, None, "person:admin")
        return client_id, token

    def resolves(self, token: str) -> str | None:
        client = self.store.find_api_client_by_token_hash(self.security.hash_api_token(token))
        return client["id"] if client else None

    def stored_token(self, material: dict, identity: Identity) -> str:
        response = use_entry(uuid.UUID(material["scope_id"]), uuid.UUID(material["entry_id"]), self.request,
                             identity=identity)
        return response.body.decode()

    def test_application_lists_and_rotates_another_token_into_material(self) -> None:
        names = {item["name"] for item in list_api_clients(self.request, self.operator)["items"]}
        self.assertEqual(names, {"Operador sintético", "Recolector sintético"})

        result = rotate_api_client(self.target_id, ApiClientTokenAction(), self.request, identity=self.operator)

        self.assertNotIn("token", result)
        self.assertTrue(result["material"]["created"])
        self.assertEqual(result["material"]["scope_id"], str(DEFAULT_ENTRY_SCOPE))
        self.assertIn("Material", result["message"])
        self.assertIsNotNone(result["previous_valid_until"])
        self.assertEqual(result["item"]["material_entry"]["entry_id"], result["material"]["entry_id"])

        replacement = self.stored_token(result["material"], self.target)
        self.assertTrue(replacement.startswith("rtfm_"))
        self.assertEqual(self.resolves(replacement), self.target_id)
        self.assertEqual(self.resolves(self.target_token), self.target_id)  # grace period
        with self.assertRaises(HTTPException) as error:
            self.stored_token(result["material"], self.operator)  # the rotating app never reads it
        self.assertEqual(error.exception.status_code, 404)

        _, payload = read_entry(self.store, self.cipher, DEFAULT_ENTRY_SCOPE, uuid.UUID(result["material"]["entry_id"]))
        self.assertEqual(payload["kind"], "token")
        self.assertEqual(payload["api_clients"], [self.target_id])
        self.assertIn("api:Operador sintético", payload["notes"])

        again = rotate_api_client(self.target_id, ApiClientTokenAction(), self.request, identity=self.operator)
        self.assertFalse(again["material"]["created"])
        self.assertEqual(again["material"]["entry_id"], result["material"]["entry_id"])
        _, payload = read_entry(self.store, self.cipher, DEFAULT_ENTRY_SCOPE, uuid.UUID(again["material"]["entry_id"]))
        self.assertEqual(payload["notes"].count("Última rotación:"), 1)
        self.assertIsNone(self.resolves(self.target_token))  # only the immediately previous token survives
        self.assertEqual(self.resolves(replacement), self.target_id)

    def test_application_rotates_its_own_token(self) -> None:
        result = rotate_api_client(self.operator_id, ApiClientTokenAction(), self.request, identity=self.operator)
        replacement = self.stored_token(result["material"], self.operator)
        self.assertEqual(self.resolves(replacement), self.operator_id)
        self.assertEqual(self.resolves(self.operator_token), self.operator_id)

    def test_grace_period_expires_and_disabling_ends_it(self) -> None:
        rotate_api_client(self.target_id, ApiClientTokenAction(), self.request, identity=self.operator)
        stored = self.store.get_api_client(self.target_id)
        stored["previous_token_expires_at"] = "2000-01-01T00:00:00Z"
        self.store._write_entity("api_client", stored)
        self.assertIsNone(self.resolves(self.target_token))

        result = rotate_api_client(self.target_id, ApiClientTokenAction(), self.request, identity=self.operator)
        current = self.stored_token(result["material"], self.target)
        update_api_client(self.target_id, ApiClientUpdate(status="disabled"), self.request, identity=self.operator)
        self.assertIsNone(self.resolves(current))
        self.assertIsNone(self.store.get_api_client(self.target_id).get("previous_token_hash"))

    def test_applications_cannot_escalate_or_reactivate(self) -> None:
        for change in (ApiClientUpdate(role=ROLE_FULL_CONTROL), ApiClientUpdate(status="active"),
                       ApiClientUpdate(status="disabled", name="Otro nombre")):
            with self.assertRaises(HTTPException) as error:
                update_api_client(self.target_id, change, self.request, identity=self.operator)
            self.assertEqual(error.exception.status_code, 403)

        update_api_client(self.target_id, ApiClientUpdate(status="disabled"), self.request, identity=self.operator)
        with self.assertRaises(HTTPException) as error:
            rotate_api_client(self.target_id, ApiClientTokenAction(), self.request, identity=self.operator)
        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.store.get_api_client(self.target_id)["status"], "disabled")

    def test_application_deletes_tokens_including_its_own(self) -> None:
        result = delete_api_client(self.target_id, self.request, identity=self.operator)
        self.assertEqual(result["item"]["status"], "deleted")
        self.assertIsNone(self.resolves(self.target_token))
        self.assertIsNone(self.store.get_api_client(self.target_id))

        delete_api_client(self.operator_id, self.request, identity=self.operator)
        self.assertIsNone(self.resolves(self.operator_token))

    def test_rotation_updates_a_linked_project_entry_in_place(self) -> None:
        project_id, entry_id = str(uuid.uuid4()), str(uuid.uuid4())
        self.store.write_custody_project(project_id, "Servicios sintéticos", [], "person:admin", create=True)
        payload = {
            "name": "Token del recolector", "kind": "token", "services": [], "filename": None,
            "username": None, "url": None, "notes": "Nota previa", "catalog_status": "active",
            "review_note": None, "value": base64.b64encode(b"valor-antiguo").decode(),
            "private_key": None, "certificate": None, "api_clients": [], "api_private_key_clients": [],
        }
        self.store.write_custody(entry_id, project_id, "person:admin", "custody.create",
                                 lambda header: seal(self.cipher, header, payload))
        admin = Identity("person:admin", "", 0, role=ROLE_FULL_CONTROL)
        self.store.update_api_client(self.target_id, "person:admin", material_entry_supplied=True,
                                     material_entry={"scope_id": project_id, "entry_id": entry_id})

        result = rotate_api_client(self.target_id, ApiClientTokenAction(), self.request, identity=self.operator)

        self.assertEqual(result["material"], {"scope_id": project_id, "entry_id": entry_id,
                                              "name": "Token del recolector", "created": False})
        _, stored = read_entry(self.store, self.cipher, uuid.UUID(project_id), uuid.UUID(entry_id))
        self.assertIn("Nota previa", stored["notes"])
        self.assertEqual(self.store.get_custody_project(project_id)["api_clients"], [self.target_id])
        self.assertEqual(self.resolves(self.stored_token(result["material"], self.target)), self.target_id)
        self.assertEqual(self.stored_token(result["material"], admin)[:5], "rtfm_")

    def test_people_still_confirm_with_their_password(self) -> None:
        person = Identity("person:admin", "", 0, user_id=str(uuid.uuid4()), role=ROLE_FULL_CONTROL)
        with self.assertRaises(HTTPException) as error:
            rotate_api_client(self.target_id, ApiClientTokenAction(), self.request, identity=person)
        self.assertEqual(error.exception.status_code, 403)
        self.assertEqual(self.resolves(self.target_token), self.target_id)


    def material_entry(self, name: str, *, private_key: bool = False) -> tuple[str, str]:
        project_id, entry_id = str(uuid.uuid4()), str(uuid.uuid4())
        self.store.write_custody_project(project_id, "Servicios sintéticos", [], "person:admin", create=True)
        payload = {
            "name": name, "kind": "ssh", "services": [], "filename": None, "username": None, "url": None,
            "notes": "Nota interna", "catalog_status": "active", "review_note": None,
            "value": base64.b64encode(b"valor-sintetico").decode(),
            "private_key": base64.b64encode(b"clave-sintetica").decode() if private_key else None,
            "certificate": None, "api_clients": [], "api_private_key_clients": [],
        }
        self.store.write_custody(entry_id, project_id, "person:admin", "custody.create",
                                 lambda header: seal(self.cipher, header, payload))
        return project_id, entry_id

    def test_application_grants_usage_to_itself_and_others(self) -> None:
        project_id, entry_id = self.material_entry("Clave de operación sintética")
        scope, entry = uuid.UUID(project_id), uuid.UUID(entry_id)
        with self.assertRaises(HTTPException):
            use_entry(scope, entry, self.request, identity=self.operator)

        catalog = access_catalog(self.request, identity=self.operator)
        item = next(row for row in catalog["items"] if row["id"] == entry_id)
        self.assertEqual(item["api_clients"], [])
        self.assertNotIn("value", item)
        self.assertNotIn("notes", item)
        self.assertEqual({client["name"] for client in catalog["clients"]}, {"Operador sintético", "Recolector sintético"})

        result = grant_entry(scope, entry, EntryGrant(client_id=self.operator_id), self.request, identity=self.operator)
        self.assertIn("Operador sintético puede usar", result["message"])
        self.assertEqual(use_entry(scope, entry, self.request, identity=self.operator).body, b"valor-sintetico")
        self.assertIn(self.operator_id, self.store.get_custody_project(project_id)["api_clients"])

        grant_entry(scope, entry, EntryGrant(client_id=self.target_id), self.request, identity=self.operator)
        self.assertEqual(use_entry(scope, entry, self.request, identity=self.target).body, b"valor-sintetico")
        revoke_entry_grant(scope, entry, uuid.UUID(self.target_id), self.request, identity=self.operator)
        with self.assertRaises(HTTPException) as error:
            use_entry(scope, entry, self.request, identity=self.target)
        self.assertEqual(error.exception.status_code, 404)
        events = [(event["action"], event.get("actor")) for event in self.store._all_audit()]
        self.assertIn(("custody.grant", "api:Operador sintético"), events)
        self.assertIn(("custody.grant_removed", "api:Operador sintético"), events)

    def test_private_key_grants_and_inactive_clients_are_checked(self) -> None:
        project_id, entry_id = self.material_entry("Certificado sintético", private_key=True)
        scope, entry = uuid.UUID(project_id), uuid.UUID(entry_id)
        grant_entry(scope, entry, EntryGrant(client_id=self.target_id, private_key=True), self.request, identity=self.operator)
        _, payload = read_entry(self.store, self.cipher, scope, entry)
        self.assertEqual(payload["api_private_key_clients"], [self.target_id])

        plain_id, plain_entry = self.material_entry("Token sintético sin clave")
        with self.assertRaises(HTTPException) as error:
            grant_entry(uuid.UUID(plain_id), uuid.UUID(plain_entry), EntryGrant(client_id=self.target_id, private_key=True),
                        self.request, identity=self.operator)
        self.assertEqual(error.exception.status_code, 422)

        update_api_client(self.target_id, ApiClientUpdate(status="disabled"), self.request, identity=self.operator)
        with self.assertRaises(HTTPException) as error:
            grant_entry(uuid.UUID(plain_id), uuid.UUID(plain_entry), EntryGrant(client_id=self.target_id),
                        self.request, identity=self.operator)
        self.assertEqual(error.exception.status_code, 422)

    def test_legacy_library_material_stays_with_people(self) -> None:
        with self.assertRaises(HTTPException) as error:
            grant_entry(uuid.uuid4(), uuid.uuid4(), EntryGrant(client_id=self.operator_id), self.request, identity=self.operator)
        self.assertEqual(error.exception.status_code, 409)

if __name__ == "__main__":
    unittest.main()
