import base64
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace
import uuid

from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ed25519
from cryptography.x509.oid import NameOID
from fastapi import HTTPException, Request

from app.api.routes.custody import (
    DEFAULT_ENTRY_SCOPE, EntryAccess, EntryUpdate, EntryValue, EntryWrite, ProjectWrite, create_catalog_entry,
    create_entry, create_project, delete_entry, edit_entry_permissions, get_entry, list_clients_for_entry,
    rotate_entry, update_access, update_details, update_value, use_entry, visible_entries,
)
from app.auth import Identity
from app.custody import CustodyError, custody_cipher, describe_certificate, seal, unseal
from app.git_repo import GitRepository
from app.permissions import ROLE_FULL_CONTROL
from app.storage import DocumentStore


class CustodyTests(unittest.TestCase):
    def setUp(self):
        self.cipher = custody_cipher(base64.b64encode(os.urandom(32)).decode())
        self.entry_id = str(uuid.uuid4())
        self.library_id = str(uuid.uuid4())

    def test_replication_restore_rotation_and_tombstone(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            git = GitRepository(root / "git", "Test", "test@example.org")
            primary = DocumentStore(root / "primary", "node-1", 90, git)
            replica = DocumentStore(root / "replica", "node-2", 90)
            payload = {"name": "synthetic-entry", "value": str(uuid.uuid4())}

            def write(action):
                return primary.write_custody(
                    self.entry_id, self.library_id, "operator", action,
                    lambda entry: seal(self.cipher, entry, payload),
                )

            original = write("custody.create")
            self.assertNotIn(payload["value"], str(primary.export_bundle()))
            self.assertNotIn(payload["name"], str(primary.export_bundle()))
            self.assertFalse(any(path.name == self.entry_id + ".json" for path in (root / "git").rglob("*")))
            self.assertEqual(replica.merge_bundle(primary.export_bundle())["applied"], 1)
            self.assertEqual(unseal(self.cipher, replica.get_custody(self.entry_id)), payload)
            with self.assertRaises(CustodyError):
                unseal(self.cipher, {**original, "library_id": str(uuid.uuid4())})
            wrong_cipher = custody_cipher(base64.b64encode(os.urandom(32)).decode())
            with self.assertRaises(CustodyError):
                unseal(wrong_cipher, original)

            payload["value"] = str(uuid.uuid4())
            updated = write("custody.rotate")
            self.assertGreater(updated["version"]["clock"], original["version"]["clock"])
            replica.merge_bundle(primary.export_bundle())
            self.assertEqual(unseal(self.cipher, replica.get_custody(self.entry_id)), payload)
            old_bundle = primary.export_bundle()
            primary.write_custody(self.entry_id, self.library_id, "operator", "custody.delete", None)
            replica.merge_bundle(primary.export_bundle())
            replica.merge_bundle(old_bundle)
            self.assertIsNone(replica.get_custody(self.entry_id))
            self.assertEqual(replica.export_bundle()["custody"][0]["status"], "deleted")
            self.assertNotIn("envelope", replica.export_bundle()["custody"][0])

    def test_projects_replicate_without_creating_document_libraries(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            primary = DocumentStore(root / "primary", "node-1", 90)
            replica = DocumentStore(root / "replica", "node-2", 90)
            project_id, client_id = str(uuid.uuid4()), str(uuid.uuid4())
            primary.write_custody_project(project_id, "Synthetic project", [client_id], "owner", create=True)
            primary.write_custody(
                self.entry_id, project_id, "owner", "custody.create",
                lambda entry: seal(self.cipher, entry, {"value": "synthetic"}),
            )
            replica.merge_bundle(primary.export_bundle())
            self.assertEqual(replica.get_custody_project(project_id)["api_clients"], [client_id])
            self.assertIsNone(replica.get_library(project_id))
            self.assertEqual(replica.legacy_custody_scopes(), set())
            self.assertEqual(unseal(self.cipher, replica.list_custody(project_id)[0]), {"value": "synthetic"})

    def test_combined_read_respects_scope_and_entry_grants(self):
        client, other_client, other_scope = (str(uuid.uuid4()) for _ in range(3))
        identity = Identity("api:synthetic", "", 0, identity_type="api", api_client_id=client)
        with tempfile.TemporaryDirectory() as directory:
            store = DocumentStore(Path(directory), "test-node", 90)

            def add(name, value, scope, grants, **details):
                payload = {
                    "name": name, "kind": "file", "value": base64.b64encode(value).decode(),
                    "private_key": None, "certificate": None, "api_clients": grants,
                    "api_private_key_clients": [], **details,
                }
                store.write_custody(
                    str(uuid.uuid4()), scope, "system:test", "custody.create",
                    lambda header: seal(self.cipher, header, payload),
                )

            add("Texto", b"texto-sintetico\n", self.library_id, [client], services=["Soporte"], filename="ajustes.env")
            add("Binario", b"\0\xff", self.library_id, [client])
            add("Sin permiso de entrada", b"test", self.library_id, [other_client])
            add("Fuera del grupo permitido", b"test", other_scope, [client])
            add("Certificado autorizado", b"certificado-sintetico", self.library_id, [client], kind="certificate")
            add("Certificado restringido", b"certificado-sintetico", self.library_id, [other_client], kind="certificate")
            metadata = {
                item["name"]: item for item in visible_entries(
                    store.list_custody(), self.cipher, identity, scope_ids={self.library_id},
                )
            }
            self.assertEqual(set(metadata), {"Texto", "Binario", "Certificado autorizado"})
            certificates = visible_entries(
                store.list_custody(), self.cipher, identity, scope_ids={self.library_id}, kind="certificate",
            )
            self.assertEqual([item["name"] for item in certificates], ["Certificado autorizado"])
            self.assertNotIn("value", certificates[0])
            self.assertEqual(metadata["Texto"]["scope_id"], self.library_id)
            self.assertEqual(metadata["Texto"]["services"], ["Soporte"])
            self.assertEqual(metadata["Texto"]["filename"], "ajustes.env")
            self.assertTrue(metadata["Texto"]["text_preview"])
            self.assertFalse(metadata["Binario"]["text_preview"])
            self.assertEqual(metadata["Binario"]["services"], [])
            self.assertNotIn("value", metadata["Texto"])

    def test_archive_keeps_direct_reference_and_original_bytes(self):
        client, other_client = str(uuid.uuid4()), str(uuid.uuid4())
        key = base64.b64encode(os.urandom(32)).decode()
        cipher = custody_cipher(key)
        identity = Identity("api:synthetic", "", 0, identity_type="api", api_client_id=client)
        denied = Identity("api:other", "", 0, identity_type="api", api_client_id=other_client)
        original = b"# Ficha de prueba\n\n```text\nvalor-sintetico\n```\n"
        usable = b"valor-sintetico"
        with tempfile.TemporaryDirectory() as directory:
            store = DocumentStore(Path(directory), "test-node", 90)
            store.write_custody_project(self.library_id, "Servicio sintético", [client, other_client], "owner", create=True)
            payload = {
                "name": "Ficha anterior", "kind": "ssh",
                "value": base64.b64encode(original).decode(),
                "display_value": base64.b64encode(usable).decode(),
                "notes": "Usar con el equipo de pruebas.",
                "private_key": None, "certificate": None, "api_clients": [client],
                "api_private_key_clients": [], "catalog_status": "archived",
            }
            store.write_custody(
                self.entry_id, self.library_id, "owner", "custody.catalog_review",
                lambda header: seal(cipher, header, payload),
            )
            self.assertEqual(visible_entries(store.list_custody(), cipher, identity), [])
            included = visible_entries(store.list_custody(), cipher, identity, include_archived=True)
            self.assertEqual([entry["id"] for entry in included], [self.entry_id])
            self.assertTrue(included[0]["text_preview"])
            self.assertNotIn("display_value", included[0])
            self.assertNotIn("notes", included[0])

            settings = SimpleNamespace(session_cookie_secure=True, custody_key=key)
            app = SimpleNamespace(state=SimpleNamespace(services=SimpleNamespace(settings=settings, store=store)))
            request = Request({
                "type": "http", "scheme": "https", "server": ("example.org", 443),
                "headers": [], "app": app, "path": "/",
            })
            scope, entry = uuid.UUID(self.library_id), uuid.UUID(self.entry_id)
            details = get_entry(scope, entry, request, identity=identity)
            self.assertEqual(details["notes"], payload["notes"])
            self.assertNotIn("value", details)
            self.assertNotIn("notes", get_entry(scope, entry, request, identity=identity, include_notes=False))
            with self.assertRaises(HTTPException) as error:
                get_entry(scope, entry, request, identity=denied)
            self.assertEqual(error.exception.status_code, 404)

            owner = Identity("person:synthetic", "", 0, role=ROLE_FULL_CONTROL)
            edited = update_details(scope, entry, EntryUpdate(name="Enlace anterior", notes="Nota corregida", kind="file"), request, identity=owner)
            self.assertEqual(edited["kind"], "file")
            self.assertEqual(edited["notes"], "Nota corregida")
            stored = unseal(cipher, store.get_custody(self.entry_id))
            self.assertEqual(stored["api_clients"], [client])
            with self.assertRaises(HTTPException) as error:
                update_details(scope, entry, EntryUpdate(name="Enlace anterior", kind="certificate"), request, identity=owner)
            self.assertEqual(error.exception.status_code, 422)
            response = use_entry(scope, entry, request, identity=identity)
            self.assertEqual(response.body, original)
            self.assertEqual(use_entry(scope, entry, request, representation="usable", identity=identity).body, usable)
            with self.assertRaises(HTTPException) as error:
                use_entry(scope, entry, request, representation="usable", identity=denied)
            self.assertEqual(error.exception.status_code, 404)

    def test_catalog_creation_and_entry_grants_preserve_existing_access_boundaries(self):
        client = str(uuid.uuid4())
        key = base64.b64encode(os.urandom(32)).decode()
        cipher = custody_cipher(key)
        admin = Identity("person:synthetic", "", 0, role=ROLE_FULL_CONTROL)
        reader = Identity("api:synthetic", "", 0, identity_type="api", api_client_id=client)
        encoded = base64.b64encode(b"synthetic-entry-value").decode()
        with tempfile.TemporaryDirectory() as directory:
            store = DocumentStore(Path(directory), "test-node", 90)
            settings = SimpleNamespace(session_cookie_secure=True, custody_key=key)
            app = SimpleNamespace(state=SimpleNamespace(services=SimpleNamespace(settings=settings, store=store)))
            request = Request({"type": "http", "scheme": "https", "server": ("example.org", 443),
                               "headers": [], "app": app, "path": "/"})
            store.create_api_client(client, "Cliente de prueba", "", "reader", "digest", "rtfm-test", None, "owner")
            standalone = create_catalog_entry(EntryWrite(name="Nueva credencial", kind="token", value=encoded), request, identity=admin)
            self.assertEqual(standalone["scope_id"], str(DEFAULT_ENTRY_SCOPE))
            self.assertEqual(standalone["api_clients"], [])
            self.assertEqual(store.get_custody_project(str(DEFAULT_ENTRY_SCOPE))["api_clients"], [])
            self.assertIsNone(store.get_library(str(DEFAULT_ENTRY_SCOPE)))

            old_scope, first, sibling = (uuid.uuid4() for _ in range(3))
            store.write_custody_project(str(old_scope), "Ámbito anterior", [], "owner", create=True)
            for entry_id, stale_grants in ((first, []), (sibling, [client])):
                payload = {"name": str(entry_id), "kind": "token", "value": encoded,
                           "private_key": None, "certificate": None, "api_clients": stale_grants,
                           "api_private_key_clients": []}
                store.write_custody(str(entry_id), str(old_scope), "owner", "custody.create", lambda header: seal(cipher, header, payload))

            self.assertEqual(list_clients_for_entry(old_scope, first, request, identity=admin)["items"][0]["id"], client)
            selection = EntryAccess(api_clients=[uuid.UUID(client)])
            with self.assertRaises(HTTPException) as legacy_rejection:
                update_access(old_scope, first, selection, request, identity=admin)
            self.assertEqual(legacy_rejection.exception.status_code, 422)
            with self.assertRaises(HTTPException) as denied_before:
                get_entry(old_scope, sibling, request, identity=reader)
            self.assertEqual(denied_before.exception.status_code, 404)

            edit_entry_permissions(old_scope, first, selection, request, identity=admin)
            self.assertEqual(use_entry(old_scope, first, request, identity=reader).body, b"synthetic-entry-value")
            with self.assertRaises(HTTPException) as denied_after:
                use_entry(old_scope, sibling, request, identity=reader)
            self.assertEqual(denied_after.exception.status_code, 404)
            edit_entry_permissions(old_scope, first, EntryAccess(), request, identity=admin)
            with self.assertRaises(HTTPException) as denied_after_revocation:
                use_entry(old_scope, first, request, identity=reader)
            self.assertEqual(denied_after_revocation.exception.status_code, 404)

    def test_full_control_application_creates_rotates_and_deletes_entries(self):
        app_id, other = str(uuid.uuid4()), str(uuid.uuid4())
        key = base64.b64encode(os.urandom(32)).decode()
        cipher = custody_cipher(key)
        admin = Identity("person:synthetic", "", 0, role=ROLE_FULL_CONTROL)
        operator = Identity("api:synthetic-app", "", 0, role=ROLE_FULL_CONTROL, identity_type="api", api_client_id=app_id)
        reader = Identity("api:synthetic-reader", "", 0, identity_type="api", api_client_id=other)
        value = lambda text: base64.b64encode(text.encode()).decode()
        with tempfile.TemporaryDirectory() as directory:
            store = DocumentStore(Path(directory), "test-node", 90)
            settings = SimpleNamespace(session_cookie_secure=True, custody_key=key)
            app = SimpleNamespace(state=SimpleNamespace(services=SimpleNamespace(settings=settings, store=store)))
            request = Request({"type": "http", "scheme": "https", "server": ("example.org", 443),
                               "headers": [], "app": app, "path": "/"})
            store.create_api_client(app_id, "Aplicación de prueba", "", "full_control", "digest", "rtfm-test", None, "owner")
            store.create_api_client(other, "Lector de prueba", "", "reader", "digest", "rtfm-test", None, "owner")

            # A project made by a person, without the application in it.
            scope = uuid.UUID(create_project(ProjectWrite(name="Proyecto ajeno"), request, identity=admin)["id"])
            created = create_entry(scope, EntryWrite(name="Clave nueva", kind="password", value=value("uno")), request, identity=operator)
            entry = uuid.UUID(created["id"])
            grants = lambda entry_id: unseal(cipher, store.get_custody(str(entry_id)))["api_clients"]
            self.assertEqual(grants(entry), [app_id])
            self.assertIn(app_id, store.get_custody_project(str(scope))["api_clients"])
            self.assertEqual(use_entry(scope, entry, request, identity=operator).body, b"uno")

            # The application shares it, rotates it without losing that grant, and the reader follows.
            edit_entry_permissions(scope, entry, EntryAccess(api_clients=[uuid.UUID(app_id), uuid.UUID(other)]), request, identity=operator)
            rotate_entry(scope, entry, EntryWrite(name="Clave nueva", kind="password", value=value("dos")), request, identity=operator)
            self.assertEqual(use_entry(scope, entry, request, identity=reader).body, b"dos")
            update_value(scope, entry, EntryValue(value=value("tres")), request, identity=operator)
            update_details(scope, entry, EntryUpdate(name="Clave renombrada"), request, identity=operator)
            self.assertEqual(use_entry(scope, entry, request, identity=operator).body, b"tres")
            self.assertEqual(sorted(grants(entry)), sorted([app_id, other]))

            delete_entry(scope, entry, request, identity=operator)
            with self.assertRaises(HTTPException) as deleted:
                use_entry(scope, entry, request, identity=operator)
            self.assertEqual(deleted.exception.status_code, 404)

            # Entries without a project, and projects of its own, are visible to the application that made them.
            standalone = create_catalog_entry(EntryWrite(name="Certificado suelto", kind="token", value=value("cuatro")), request, identity=operator)
            self.assertEqual(grants(standalone["id"]), [app_id])
            own = create_project(ProjectWrite(name="Proyecto propio"), request, identity=operator)
            self.assertIn(app_id, store.get_custody_project(own["id"])["api_clients"])

            # Envelopes bound to a legacy library stay with people.
            legacy_scope, legacy_entry = uuid.uuid4(), uuid.uuid4()
            payload = {"name": "antigua", "kind": "token", "value": value("x"), "private_key": None,
                       "certificate": None, "api_clients": [app_id], "api_private_key_clients": []}
            store.write_custody(str(legacy_entry), str(legacy_scope), "owner", "custody.create", lambda header: seal(cipher, header, payload))
            with self.assertRaises(HTTPException) as legacy:
                delete_entry(legacy_scope, legacy_entry, request, identity=operator)
            self.assertEqual(legacy.exception.status_code, 409)

    def test_login_fields_are_encrypted_and_follow_individual_entry_permissions(self):
        client, other_client = str(uuid.uuid4()), str(uuid.uuid4())
        key = base64.b64encode(os.urandom(32)).decode()
        cipher = custody_cipher(key)
        owner = Identity("person:synthetic", "", 0, role=ROLE_FULL_CONTROL)
        reader = Identity("api:synthetic", "", 0, identity_type="api", api_client_id=client)
        denied = Identity("api:denied", "", 0, identity_type="api", api_client_id=other_client)
        username, url = "operación@example.org", "https://example.org/iniciar?next=%2Fpanel"
        password = b"valor-sintetico"

        with tempfile.TemporaryDirectory() as directory:
            store = DocumentStore(Path(directory), "test-node", 90)
            settings = SimpleNamespace(session_cookie_secure=True, custody_key=key)
            app = SimpleNamespace(state=SimpleNamespace(services=SimpleNamespace(settings=settings, store=store)))
            request = Request({"type": "http", "scheme": "https", "server": ("example.org", 443),
                               "headers": [], "app": app, "path": "/"})
            for ident, name in ((client, "Cliente autorizado"), (other_client, "Cliente sin acceso")):
                store.create_api_client(ident, name, "", "reader", f"digest-{ident}", "rtfm-test", None, "owner")
            created = create_catalog_entry(EntryWrite(
                name="Inicio de sesión de prueba", kind="password", value=base64.b64encode(password).decode(),
                username=username, url=url, api_clients=[uuid.UUID(client)],
            ), request, identity=owner)
            scope, entry = uuid.UUID(created["scope_id"]), uuid.UUID(created["id"])
            store.write_custody_project(str(scope), "Credenciales", [client, other_client], "owner", create=False)
            bundle = str(store.export_bundle())
            self.assertNotIn(username, bundle)
            self.assertNotIn(url, bundle)
            self.assertNotIn(password.decode(), bundle)

            self.assertEqual(get_entry(scope, entry, request, identity=reader)["username"], username)
            self.assertEqual(get_entry(scope, entry, request, identity=reader)["url"], url)
            self.assertNotIn("username", visible_entries(store.list_custody(), cipher, reader)[0])
            summary = get_entry(scope, entry, request, identity=reader, include_notes=False)
            self.assertTrue(summary["has_username"])
            self.assertTrue(summary["has_url"])
            self.assertTrue({"username", "url", "notes", "value"}.isdisjoint(summary))
            with self.assertRaises(HTTPException) as no_details:
                get_entry(scope, entry, request, identity=denied, include_notes=False)
            self.assertEqual(no_details.exception.status_code, 404)

            for part, expected in (("value", password), ("username", username.encode()), ("url", url.encode())):
                response = use_entry(scope, entry, request, part=part, identity=reader)
                self.assertEqual(response.body, expected)
                self.assertEqual(response.headers["cache-control"], "no-store")
                with self.assertRaises(HTTPException) as no_use:
                    use_entry(scope, entry, request, part=part, identity=denied)
                self.assertEqual(no_use.exception.status_code, 404)

            updated_value = EntryValue(value=base64.b64encode(b"valor-nuevo-sintetico").decode())
            update_value(scope, entry, updated_value, request, identity=owner)
            self.assertEqual(get_entry(scope, entry, request, identity=reader)["username"], username)
            self.assertEqual(get_entry(scope, entry, request, identity=reader)["url"], url)
            update_details(scope, entry, EntryUpdate(name="Inicio de sesión de prueba", url=None), request, identity=owner)
            self.assertIsNone(get_entry(scope, entry, request, identity=reader)["url"])
            self.assertFalse(get_entry(scope, entry, request, identity=reader, include_notes=False)["has_url"])
            with self.assertRaises(HTTPException) as absent_url:
                use_entry(scope, entry, request, part="url", identity=reader)
            self.assertEqual(absent_url.exception.status_code, 404)

    def test_login_url_rejects_embedded_credentials_and_unsafe_links(self):
        for url in ("javascript:alert(1)", "https://user:password@example.org", "//example.org",
                    "https://example.org:invalid", "https://example.org/one\ntwo"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                EntryUpdate(name="Acceso de prueba", url=url)

    def test_certificate_rejects_mismatched_and_embedded_keys(self):
        private_key = ed25519.Ed25519PrivateKey.generate()
        other_key = ed25519.Ed25519PrivateKey.generate()
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "example.org")])
        now = datetime.now(timezone.utc)
        pem = (
            x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
            .public_key(private_key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now).not_valid_after(now + timedelta(days=30)).sign(private_key, None)
        ).public_bytes(serialization.Encoding.PEM)

        def key_pem(key):
            return key.private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
            )

        self.assertIn("expires_at", describe_certificate(pem + pem, key_pem(private_key)))
        with self.assertRaises(CustodyError):
            describe_certificate(pem, key_pem(other_key))
        with self.assertRaises(CustodyError):
            describe_certificate(pem + key_pem(private_key), None)
