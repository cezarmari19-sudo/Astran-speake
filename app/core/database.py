"""
app/core/database.py

Strat de acces la baza de date: engine async, session factory și
dependency injection pentru FastAPI.

Responsabilitate unică (SRP): acest modul NU normalizează sau validează
URL-uri de conexiune — asta e treaba `config.py`. Aici doar construim
engine-ul și sesiunile pornind de la o configurație deja garantat validă.
"""
from __future__ import annotations

import logging
from typing import AsyncGenerator

from sqlalchemy import event
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import NullPool

from .config import get_settings

logger = logging.getLogger(__name__)

settings = get_settings()

_IS_SQLITE = settings.database_url.startswith("sqlite")

_engine_kwargs: dict = {
    "echo": settings.environment == "development",
    "pool_pre_ping": True,  # detectează conexiuni moarte (ex. Render care închide idle connections)
}

if _IS_SQLITE:
    # SQLite (folosit doar local, în dev — un singur fișier, fără conexiuni
    # concurente reale) nu beneficiază de un connection pool cu mai multe
    # sloturi. `pool_size`/`max_overflow` sunt parametri specifici QueuePool;
    # aplicați necondiționat pot fi irelevanți sau chiar respinși de
    # combinația dialect/pool aleasă implicit pentru SQLite. Setăm explicit
    # NullPool (o conexiune nouă per operație) ca să eliminăm orice ambiguitate.
    _engine_kwargs["poolclass"] = NullPool
else:
    # PostgreSQL (producție, Render) — pool dimensionat pentru planul free
    # (număr limitat de conexiuni simultane permise de provider).
    _engine_kwargs["pool_recycle"] = 3600
    _engine_kwargs["pool_size"] = 5
    _engine_kwargs["max_overflow"] = 10

engine: AsyncEngine = create_async_engine(settings.database_url, **_engine_kwargs)

if _IS_SQLITE:

    @event.listens_for(engine.sync_engine, "connect")
    def _configure_sqlite_connection(dbapi_connection, _connection_record) -> None:
        """
        SQLite dezactivează implicit foreign key enforcement și folosește
        jurnalizare care blochează ușor sub scriere concurentă. Ambele
        contează aici: FastAPI (requests) și APScheduler (cleanup la 6h)
        ating aceeași bază de date din task-uri async diferite.

        - WAL: reduce erorile 'database is locked' la scrieri concurente.
        - foreign_keys=ON: fără asta, integritatea referențială declarată
          în modele (ex. OfflineMessage.recipient_id -> users.full_id) nu
          e verificată deloc pe SQLite — un bug care ar trece neobservat
          în dev și ar apărea abia în producție, unde Postgres o impune
          implicit. Aliniem comportamentul dev cu cel de producție.
        """
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

AsyncSessionFactory = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,  # obiectele rămân utilizabile după commit (necesar: multe endpoint-uri citesc atribute din obiect după commit implicit)
)


class Base(DeclarativeBase):
    """Clasă de bază declarativă pentru toate modelele ORM."""

    pass


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """
    Dependency FastAPI: o sesiune per request, cu commit/rollback automat.

    - commit() se face o singură dată, după ce handler-ul a returnat cu succes.
    - orice excepție -> rollback, apoi re-propagată (nu o înghițim aici;
      FastAPI/handler-ul decide ce cod HTTP corespunde).
    - close() explicit în finally, ca sesiunea să fie eliberată către pool
      indiferent de calea de ieșire (succes, excepție sau chiar disconnect
      de client la jumătatea request-ului).
    """
    async with AsyncSessionFactory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()


async def init_db() -> None:
    """
    Creează schema la pornire, dacă nu există deja.

    Notă arhitecturală: pentru acest proiect (dezvoltare solo, fără terminal
    local, deploy prin GitHub Actions/Render) `create_all()` e ales deliberat
    în locul migrațiilor Alembic — schema e mică și stabilă, iar Alembic ar
    adăuga o etapă manuală (generare + rulare migrație) greu de dus dintr-un
    workflow bazat exclusiv pe GitHub web UI. Dacă schema începe să evolueze
    des în producție (coloane noi pe users/messages cu date existente de
    păstrat), `create_all()` nu va aplica acele schimbări pe un DB deja
    existent — la acel moment merită migrat la Alembic.
    """
    async with engine.begin() as conn:
        from ..models.group import Group  # noqa: F401
        from ..models.message import OfflineMessage  # noqa: F401
        from ..models.user import User  # noqa: F401

        await conn.run_sync(Base.metadata.create_all)
    logger.info(
        "Schema bazei de date verificată/creată (%s)",
        "SQLite" if _IS_SQLITE else "PostgreSQL",
    )


async def close_db() -> None:
    """
    Eliberează conexiunile din pool la shutdown.

    Apel recomandat din lifespan-ul din main.py, după `scheduler.shutdown()`,
    ca să nu rămână conexiuni orfane deschise către Postgres la fiecare
    redeploy/restart pe Render:

        scheduler.shutdown()
        await close_db()
    """
    await engine.dispose()
    logger.info("Conexiunile la baza de date au fost eliberate")