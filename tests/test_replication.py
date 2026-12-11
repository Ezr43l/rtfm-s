import io
import json
import os
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

from app.storage import DocumentStore
from app.replication import ROLE_ACTIVE, ReplicationError, _post_json, sync_once, validate_incoming_bundle
from app.settings import Settings


def bundle(node: str = "node-b") -> dict:
    return {
        "schema_version": 6,
        "node": node,
        "clock": 1,
        "libraries": [],
        "categories": [],
        "users": [],
        "api_clients": [],
        "documents": [],
        "vault": [],
        "audit": [],
    }


class ReplicationContractTests(unittest.TestCase):
    def settings(self) -> Settings:
        with patch.dict(
            os.environ,
            {
                "NODE_NAME": "node-a",
                "PEERS": "node-b=https://node-b.example:7400",
            },
            clear=True,
        ):
            return Settings.from_env()

    def test_declared_peer_and_schema_are_accepted(self) -> None:
        self.assertEqual(validate_incoming_bundle(bundle(), self.settings())["node"], "node-b")

    def test_unknown_source_is_rejected(self) -> None:
        with self.assertRaises(ReplicationError):
            validate_incoming_bundle(bundle("node-c"), self.settings())

    def test_incomplete_or_old_schema_is_rejected(self) -> None:
        invalid = bundle()
        invalid["schema_version"] = 5
        with self.assertRaises(ReplicationError):
            validate_incoming_bundle(invalid, self.settings())


class FakeResponse(io.BytesIO):
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


class ReplicationResponseSizeTests(unittest.TestCase):
    def settings(self, megabytes: str) -> Settings:
        with patch.dict(os.environ, {"NODE_NAME": "node-a", "PEERS": "node-b=https://node-b.example:7400",
                                     "MAX_REPLICATION_MB": megabytes}, clear=True):
            return Settings.from_env()

    def answer(self, size: int) -> bytes:
        return json.dumps({"status": "applied", "newer_bundle": {"padding": "x" * size}}).encode()

    def test_peer_may_return_a_newer_bundle_larger_than_two_mebibytes(self) -> None:
        body = self.answer(3 * 1024 * 1024)
        with patch("urllib.request.urlopen", return_value=FakeResponse(body)), patch("app.replication._ssl_context", return_value=None):
            status, response = _post_json("https://node-b.example:7400/api/internal/receive", {}, self.settings("8"))
        self.assertEqual(status, 200)
        self.assertEqual(len(response["newer_bundle"]["padding"]), 3 * 1024 * 1024)

    def test_answer_above_the_replication_limit_is_rejected(self) -> None:
        body = self.answer(int(1.5 * 1024 * 1024))
        with patch("urllib.request.urlopen", return_value=FakeResponse(body)), patch("app.replication._ssl_context", return_value=None):
            status, response = _post_json("https://node-b.example:7400/api/internal/receive", {}, self.settings("1"))
        self.assertEqual(status, 0)
        self.assertIn("MAX_REPLICATION_MB", response["detail"])


class SyncRecordTests(unittest.TestCase):
    def settings(self) -> Settings:
        with patch.dict(os.environ, {"NODE_NAME": "node-a", "PEERS": "node-b=https://node-b.example:7400",
                                     "REPLICATION_TOKEN": "x" * 40}, clear=True):
            return Settings.from_env()

    def test_newer_bundle_from_a_peer_is_merged_but_never_stored(self) -> None:
        with tempfile.TemporaryDirectory() as source_dir, tempfile.TemporaryDirectory() as peer_dir:
            store = DocumentStore(Path(source_dir), "node-a", 90)
            peer = DocumentStore(Path(peer_dir), "node-b", 90)
            library = peer.create_library("Operación", "node-b")["id"]
            peer.create("Secreto de la réplica", "contenido restringido", "node-b", library_id=library)
            newer = peer.export_bundle()
            answer = (200, {"status": "applied", "applied": 0, "ignored": 1, "newer_bundle": newer})
            with patch("app.replication._post_json", return_value=answer), \
                 patch("app.replication.validate_incoming_bundle"):
                outcome = sync_once(store, self.settings(), ROLE_ACTIVE)
            stored = store._state()["peers"]["node-b"]
            self.assertTrue(stored["newer_bundle_received"])
            self.assertNotIn("newer_bundle", stored["response"])
            self.assertNotIn("newer_bundle", outcome["peers"]["node-b"]["response"])
            self.assertNotIn("contenido restringido", store.audit_path.read_text(encoding="utf-8"))
            self.assertIn("Secreto de la réplica", [doc["title"] for doc in store.list_documents()])

    def test_failed_peer_records_a_readable_error(self) -> None:
        with tempfile.TemporaryDirectory() as source_dir:
            store = DocumentStore(Path(source_dir), "node-a", 90)
            with patch("app.replication._post_json", return_value=(0, {"detail": "TimeoutError: sin respuesta"})):
                sync_once(store, self.settings(), ROLE_ACTIVE)
            stored = store._state()["peers"]["node-b"]
            self.assertFalse(stored["ok"])
            self.assertEqual(stored["error"], "TimeoutError: sin respuesta")


if __name__ == "__main__":
    unittest.main()
