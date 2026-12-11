"""Authenticated encryption and validation for the separate custody catalog."""

from __future__ import annotations

import base64
import binascii
import json
import os
import re
from typing import Any

from cryptography import x509
from cryptography.exceptions import InvalidTag, UnsupportedAlgorithm
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


MAX_VALUE_BYTES = 256 * 1024
MAX_ENCODED_LENGTH = 4 * ((MAX_VALUE_BYTES + 2) // 3)


class CustodyError(ValueError):
    pass


def custody_cipher(key: str) -> AESGCM:
    try:
        raw = base64.b64decode(key, altchars=b"-_", validate=True)
        if len(raw) != 32:
            raise ValueError
        return AESGCM(raw)
    except (ValueError, binascii.Error):
        raise CustodyError("La clave de custodia debe codificar 32 bytes en Base64") from None


def decode_value(value: str) -> bytes:
    try:
        decoded = base64.b64decode(value, validate=True)
        if not decoded or len(decoded) > MAX_VALUE_BYTES:
            raise ValueError
        return decoded
    except (ValueError, binascii.Error):
        raise CustodyError("El contenido debe ser Base64 válido y ocupar como máximo 256 KiB") from None


def describe_certificate(certificate: bytes, private_key: bytes | None) -> dict[str, str]:
    try:
        # The certificate part must never carry an embedded private key or other data.
        marker = rb"\s*-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----"
        if not re.fullmatch(rb"(?:" + marker + rb")+\s*", certificate):
            raise ValueError
        chain = x509.load_pem_x509_certificates(certificate)
        leaf = chain[0]
        if private_key is not None:
            key = serialization.load_pem_private_key(private_key, password=None)
            if key.public_key().public_bytes(
                serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
            ) != leaf.public_key().public_bytes(
                serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
            ):
                raise ValueError
    except (ValueError, TypeError, IndexError, UnsupportedAlgorithm):
        raise CustodyError("El certificado PEM o su clave privada no son válidos o no corresponden") from None
    return {
        "not_before": max(cert.not_valid_before_utc for cert in chain).isoformat(),
        "expires_at": min(cert.not_valid_after_utc for cert in chain).isoformat(),
    }


def _associated_data(entry: dict[str, Any]) -> bytes:
    header = {field: entry[field] for field in ("id", "library_id", "status", "version")}
    return b"rtfm-custody:v1:" + json.dumps(header, sort_keys=True, separators=(",", ":")).encode()


def seal(cipher: AESGCM, entry: dict[str, Any], payload: dict[str, Any]) -> str:
    nonce = os.urandom(12)
    encrypted = cipher.encrypt(nonce, json.dumps(payload).encode(), _associated_data(entry))
    return base64.b64encode(nonce + encrypted).decode("ascii")


def unseal(cipher: AESGCM, entry: dict[str, Any]) -> dict[str, Any]:
    try:
        raw = base64.b64decode(entry["envelope"], validate=True)
        return json.loads(cipher.decrypt(raw[:12], raw[12:], _associated_data(entry)))
    except (InvalidTag, ValueError, KeyError, TypeError):
        raise CustodyError("No se puede descifrar la entrada de custodia") from None
