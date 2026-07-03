"""
app/core/config.py

Configurare centralizată via variabile de mediu (12-factor app).
`get_settings()` e cache-uit (lru_cache) => Singleton: o singură instanță
`Settings`, citită o singură dată la primul apel, apoi refolosită peste tot.
"""
from functools import lru_cache
from typing import Literal

from pydantic import ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """
    Sursă unică de adevăr pentru configurație. Orice validare de format sau
    de coerență a valorilor trăiește aici (nu în database.py/security.py),
    ca restul aplicației să primească mereu o configurație deja garantat
    validă — fail-fast la pornire, nu la primul request al unui utilizator.
    """

    database_url: str = "sqlite+aiosqlite:///./astran_dev.db"
    secret_key: str = "dev-secret-change-in-production"
    environment: Literal["development", "staging", "production"] = "development"

    # Constante arhitecturale Zero-Knowledge — full_id (privat, 20 caractere,
    # nu părăsește niciodată dispozitivul decât criptat/verificat) vs.
    # display_id (public, primele 7 caractere din full_id).
    full_id_length: int = 20
    display_id_length: int = 7
    message_expiry_days: int = 14
    media_queue_max_mb: int = 700

    # Rate limiting — vezi app/middleware/rate_limiter.py. Două praguri:
    # unul general (aplicat global, orice endpoint, prin middleware-ul din
    # main.py) și unul strict (de adăugat explicit doar pe rutele care ating
    # verificarea de identitate sau lookup de contact — cele mai costisitoare
    # pentru baza de date per cerere: /ws/{full_id}, /messages/send,
    # /groups/create, /groups/join, /users/resolve).
    rate_limit_default_max_requests: int = 120
    rate_limit_default_window_seconds: int = 60
    rate_limit_strict_max_requests: int = 10
    rate_limit_strict_window_seconds: int = 60

    model_config = SettingsConfigDict(env_file=".env", case_sensitive=False)

    @field_validator("database_url")
    @classmethod
    def normalize_database_url(cls, v: str) -> str:
        """
        Forțează driverul async corect indiferent cum vine URL-ul din
        exterior. Unele platforme (Render, Heroku) livrează conexiunea la
        Postgres ca `postgres://` (schemă veche) sau `postgresql://`
        (schemă nouă, dar tot sincronă) — SQLAlchemy 2.x are nevoie explicit
        de `postgresql+asyncpg://` pentru engine-ul async.
        """
        if not v or not v.strip():
            raise ValueError("database_url nu poate fi gol")
        v = v.strip()
        if v.startswith("postgres://"):
            return v.replace("postgres://", "postgresql+asyncpg://", 1)
        if v.startswith("postgresql://") and "+asyncpg" not in v:
            return v.replace("postgresql://", "postgresql+asyncpg://", 1)
        return v

    @field_validator(
        "full_id_length",
        "display_id_length",
        "message_expiry_days",
        "media_queue_max_mb",
        "rate_limit_default_max_requests",
        "rate_limit_default_window_seconds",
        "rate_limit_strict_max_requests",
        "rate_limit_strict_window_seconds",
    )
    @classmethod
    def must_be_positive(cls, v: int, info: ValidationInfo) -> int:
        if v <= 0:
            raise ValueError(f"{info.field_name} trebuie să fie un număr pozitiv")
        return v

    @model_validator(mode="after")
    def validate_id_length_relationship(self) -> "Settings":
        """display_id e prin definiție un prefix al lui full_id — dacă
        cineva schimbă una din constante fără cealaltă, modelul de
        securitate se rupe silențios. Blocăm asta la pornire."""
        if self.display_id_length >= self.full_id_length:
            raise ValueError(
                "display_id_length trebuie să fie strict mai mic decât "
                "full_id_length (display_id e un prefix public al full_id-ului)."
            )
        return self

    @model_validator(mode="after")
    def guard_against_default_secret_in_production(self) -> "Settings":
        """Fail-fast dacă rulează în producție cu secretul implicit de dev —
        mai bine un deploy care nu pornește decât o gaură de securitate
        care trece neobservată."""
        if self.environment == "production" and self.secret_key == "dev-secret-change-in-production":
            raise ValueError(
                "SECRET_KEY implicit (dev) detectat în producție. Setează "
                "variabila de mediu SECRET_KEY cu o valoare unică înainte de deploy."
            )
        return self


@lru_cache()
def get_settings() -> Settings:
    return Settings()