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

# Lungimea unui username e o constantă de protocol fixă (parte din formatul
# de UI/afișare — vezi și User.username: String(10) din models/user.py),
# nu configurare per-deployment ca full_id_length. De asta rămâne literal
# aici, nu în Settings.
_USERNAME_MIN_LENGTH = 1
_USERNAME_MAX_LENGTH = 10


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


def validate_username_format(username: str) -> str:
    """
    Normalizează (strip) și validează un username: 1-10 caractere după
    curățare.

    Ridică ValueError direct (nu întoarce bool ca validate_full_id) fiindcă
    fiecare apelant are nevoie și de valoarea normalizată, nu doar de un
    răspuns da/nu — evită ca fiecare field_validator din API (users.py,
    messages.py, groups.py — toate repetau exact aceeași logică de
    strip() + verificare lungime) să reimplementeze el însuși pasul de strip.
    """
    if not isinstance(username, str):
        raise ValueError("username invalid: trebuie să fie text")
    cleaned = username.strip()
    if not (_USERNAME_MIN_LENGTH <= len(cleaned) <= _USERNAME_MAX_LENGTH):
        raise ValueError(
            f"username trebuie să aibă între {_USERNAME_MIN_LENGTH} și "
            f"{_USERNAME_MAX_LENGTH} caractere"
        )
    return cleaned