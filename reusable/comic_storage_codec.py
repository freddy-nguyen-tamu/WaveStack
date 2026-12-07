"""Read the length-preserving Open Reader private archive storage format.
The fixed password is a reversible encoding, not meaningful confidentiality.
Only an exact, trusted original SHA-256 authorizes successful decoding.
"""
import hashlib
import re


def restore_storage(raw, expected):
    if not re.fullmatch(r'[a-f0-9]{64}', expected):
        raise ValueError('Invalid original SHA-256')
    if hashlib.sha256(raw).hexdigest() == expected:
        return raw
    # Lazy import: old plaintext archives work without this optional dependency.
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    key = hashlib.sha256(b'open-reader-storage-v1:1234').digest()
    counter = bytes.fromhex(expected[:24]) + b'\0'*4
    decryptor = Cipher(algorithms.AES(key), modes.CTR(counter)).decryptor()
    plain = decryptor.update(raw) + decryptor.finalize()
    if hashlib.sha256(plain).hexdigest() != expected:
        raise ValueError('Storage integrity mismatch')
    return plain


def encode_storage(raw, expected):
    """Encode authorized private archive bytes before the first upload.

    Reuse the existing versioned storage format; verify the original digest.
    Idempotent for a previously encoded checkpoint.
    """
    plain = restore_storage(raw, expected)
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    key = hashlib.sha256(b'open-reader-storage-v1:1234').digest()
    counter = bytes.fromhex(expected[:24]) + b'\0'*4
    enc = Cipher(algorithms.AES(key), modes.CTR(counter)).encryptor()
    return enc.update(plain) + enc.finalize()
