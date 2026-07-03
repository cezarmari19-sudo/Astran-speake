"""
app/models/validators.py

Validare de format reutilizată de User.full_id și Group.group_id — ambii
sunt identificatori "compleți" de 20 caractere alfanumerice, generați
CSPRNG pe client, niciodată aleși de server. Extras aici ca regula să fie
definită o singură dată (DRY): dacă core.security.validate_full_id se
schimbă vreodată (alt alfabet, altă lungime), ambele modele beneficiază
automat, fără să umbli în două fișiere.

Relația display_id = prefixul public al identificatorului complet NU e
verificată aici, la nivel de atribut Python. @validates rulează per-coloană,
în ordinea în care sunt setate argumentele constructorului — o verificare
încrucișată aici ar deveni fragilă, dependentă de ordinea exactă de
asignare. E aplicată în schimb ca CHECK constraint la nivel de bază de
date (vezi __table_args__ din user.py și group.py), care se evaluează
mereu pe rândul complet, indiferent de ordine.
"""
from ..core import security as _security


def validate_id_format(value: str, *, expected_length: int, field_name: str) -> str:
    """Ridică ValueError cu mesaj clar dacă `value` nu respectă formatul unui
    identificator complet (lungime exactă + alfanumeric ASCII). Reutilizează
    exact regula din core/security.py — o singură definiție a conceptului."""
    if not _security.validate_full_id(value):
        raise ValueError(
            f"{field_name} invalid: trebuie să aibă exact {expected_length} "
            "de caractere alfanumerice ASCII"
        )
    return value