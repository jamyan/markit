import hashlib
import hmac
import secrets


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2**15, r=8, p=1, maxmem=64 * 1024**2)
    return f"{salt}:{digest.hex()}"


def verify_password(password, encoded):
    return hmac.compare_digest(hash_password(password, encoded.split(":")[0]), encoded)


def token_digest(token):
    return hashlib.sha256(token.encode()).hexdigest()
