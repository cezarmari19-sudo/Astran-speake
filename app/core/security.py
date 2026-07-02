"""
app/core/security.py

Validări de FORMAT și comparații criptografic sigure — fără atingere de
bază de date. Verificarea reală de proprietate (că un (full_id, username)
chiar aparține unui cont existent) e izolată separat, în stratul de
servicii, ca să poată fi testată fără mock la DB și ca modulul ăsta să
rămână pur și rapid (rulează pe hot path-ul fiecărui request).
"""
import hmac
import string

from .config import get_settings

settings = get_settings()

# Construit o singură dată la import, nu la fiecare apel. validate_full_id()
# rulează la fiecare înregistrare, mesaj trimis, creare/join grup și
# conexiune WebSocket — un set alocat per-apel ar fi risipă repetată de
# CPU/memorie pentru un cost zero beneficiu.
_ALLOWED_ID_CHARS = frozenset(string.ascii_letters + string.digits)


def validate_full_id(full_id: str) -> bool:
    """
    Validează un full_id: lungime exactă + doar caractere alfanumerice ASCII.

    Deliberat NU folosim `str.isalnum()`: acea metodă acceptă și cifre/litere
    Unicode non-ASCII (ex. cifre arabe, litere chirilice), ceea ce ar permite
    ID-uri vizual ambigue (homoglife). Whitelist explicit = fără surprize.
    """
    if not isinstance(full_id, str) or len(full_id) != settings.full_id_length:
        return False
    return all(c in _ALLOWED_ID_CHARS for c in full_id)


def verify_identity(full_id: str, display_id: str) -> bool:
    """
    Verificare de FORMAT: confirmă că `display_id` este exact prefixul
    public (primele `display_id_length` caractere) al lui `full_id`.

    NU verifică proprietatea reală asupra contului — pentru asta e nevoie
    de o interogare în baza de date (vezi stratul de servicii identity).
    Comparația foloseşte hmac.compare_digest (timp constant), ca durata
    răspunsului să nu scurgă informație despre câte caractere se potrivesc.
    """
    if not validate_full_id(full_id):
        return False
    if not isinstance(display_id, str) or len(display_id) != settings.display_id_length:
        return False
    expected = full_id[: settings.display_id_length]
    return hmac.compare_digest(expected, display_id)