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


# ─── Reconciliere de schemă pentru coloane adăugate ulterior în modele ──
#
# Listă explicită, auditabilă manual, de coloane care au fost adăugate în
# modelele ORM DUPĂ ce tabelele corespunzătoare fuseseră deja create într-un
# mediu (de regulă producție). `create_all()` (mai jos) nu modifică
# niciodată o tabelă existentă — creează doar tabele complet absente — deci
# fără acest pas, o coloană nouă în model rămâne invizibilă pentru Postgres,
# provocând `asyncpg.exceptions.UndefinedColumnError` la primul SELECT care
# o referențiază.
#
# De ce o listă explicită și nu diff automat schemă-model->schemă-DB:
# un diff automat ar reimplementa, parțial și fragil, exact ce face Alembic
# corect și testat — pentru o singură coloană lipsă, complexitatea nu se
# justifică (KISS). Lista rămâne mică intenționat: dacă evoluția schemei
# devine frecventă, semnalul de a migra la Alembic e chiar creșterea
# acestei liste peste 3-4 intrări.
#
# Format per intrare: (nume_tabelă, nume_coloană, clauză DDL pentru ALTER).
# Coloana e adăugată NULL-abilă inițial (indiferent de `nullable=False` din
# model) pentru rânduri deja existente fără valoare — apoi backfill-uită cu
# valoarea implicită a modelului, ca rândurile vechi să rămână valide.
_SCHEMA_RECONCILIATIONS: tuple[tuple[str, str, str], ...] = (
    (
        "users",
        "username",
        "ALTER TABLE users ADD COLUMN username VARCHAR(10)",
    ),
    (
        "offline_messages",
        "group_id",
        "ALTER TABLE offline_messages ADD COLUMN group_id VARCHAR(20) REFERENCES groups(group_id) ON DELETE SET NULL",
    ),
)


async def _reconcile_schema_gaps(conn) -> None:
    """
    Adaugă defensiv coloanele din `_SCHEMA_RECONCILIATIONS` care lipsesc
    dintr-o tabelă deja existentă, apoi le populează cu o valoare implicită
    validă pentru rândurile vechi.

    Idempotentă: verifică explicit existența coloanei via `inspect()`
    înainte de orice `ALTER TABLE` — la restart-uri repetate (fiecare
    redeploy pe Render rulează `init_db()` din nou), o coloană deja
    reconciliată e recunoscută ca atare și săltată, fără eroare
    "column already exists".

    Nu face nimic pentru tabele complet absente: dacă tabela nu există,
    `inspect(conn).has_table(...)` întoarce False, iar `create_all()`
    (apelat imediat după, în `init_db`) o va crea deja cu schema completă
    din model — reconcilierea nu are rol acolo.
    """
    from sqlalchemy import inspect, text

    # NOTĂ: `inspect()` este sincron, iar `conn` aici e o `AsyncConnection` —
    # de aceea fiecare verificare de mai jos trece explicit prin
    # `conn.run_sync(lambda sync_conn: ...)`, nu prin `inspect(conn)` direct
    # (care ar produce un inspector legat greșit de tipul de conexiune).
    for table_name, column_name, alter_ddl in _SCHEMA_RECONCILIATIONS:
        table_exists = await conn.run_sync(
            lambda sync_conn, _table=table_name: inspect(sync_conn).has_table(_table)
        )
        if not table_exists:
            continue

        existing_columns = await conn.run_sync(
            lambda sync_conn, _table=table_name: {
                col["name"] for col in inspect(sync_conn).get_columns(_table)
            }
        )
        if column_name in existing_columns:
            continue

        logger.warning(
            "Coloană lipsă detectată: %s.%s — se aplică reconciliere de schemă.",
            table_name,
            column_name,
        )
        await conn.execute(text(alter_ddl))

        if table_name == "users" and column_name == "username":
            # Backfill pentru rândurile create înainte ca `username` să
            # existe — valoarea implicită trebuie să coincidă cu
            # `default="Anonim"` din User.username (models/user.py), ca
            # rândurile vechi și cele noi să rămână indistinctibile din
            # perspectiva restului aplicației.
            await conn.execute(
                text("UPDATE users SET username = 'Anonim' WHERE username IS NULL")
            )

            # `ALTER COLUMN ... SET NOT NULL` e sintaxă specifică PostgreSQL
            # — SQLite nu o suportă deloc (orice ALTER TABLE pe SQLite e
            # limitat la ADD COLUMN/RENAME/DROP simple, fără modificare de
            # constrângeri). Omis intenționat pe SQLite, nu doar "uitat":
            # mediul de dezvoltare local pornește de regulă de la un fișier
            # .db recreat de la zero, deci scenariul "coloană lipsă pe
            # tabelă deja populată" e mult mai puțin relevant acolo — iar
            # coloana rămâne oricum validă funcțional (NULL-abilă, cu
            # valoarea implicită deja aplicată prin backfill-ul de mai sus).
            if not _IS_SQLITE:
                await conn.execute(
                    text("ALTER TABLE users ALTER COLUMN username SET NOT NULL")
                )

        logger.info("Reconciliere aplicată cu succes: %s.%s", table_name, column_name)


# ─── Reconciliere de TIP pentru coloane existente cu tip/lungime greșită ──
#
# Diferă de `_SCHEMA_RECONCILIATIONS` de mai sus: acolo coloana LIPSEA
# complet din tabelă. Aici coloana EXISTĂ, dar cu un tip incompatibil cu
# modelul curent — de regulă rămas dintr-o versiune anterioară a modelului,
# de dinainte ca `create_all()` să fi creat prima dată acea tabelă (schema
# inițială a fost "înghețată" la acel moment; modificările ulterioare din
# model nu se mai propagă automat, exact ca la coloanele lipsă).
#
# Caz concret care a motivat acest mecanism: `group_members.user_id` a
# ajuns creată ca VARCHAR(1) în loc de VARCHAR(20) (probabil o coloană
# boolean/enum de un caracter dintr-o iterație veche a modelului, la care
# tabela `group_members` s-a creat prima dată). Rezultat în producție:
# `asyncpg.exceptions.StringDataRightTruncationError: value too long for
# type character varying(1)` la orice INSERT cu un full_id real (20 car.),
# deci imposibil de creat sau alăturat la un grup.
#
# Format per intrare: (tabelă, coloană, lungime_varchar_așteptată, DDL).
# `USING` e necesar pe PostgreSQL la îngustarea/lărgirea unui VARCHAR
# existent cu date deja prezente — fără el, ALTER COLUMN TYPE eșuează dacă
# tabela nu e goală.
_SCHEMA_TYPE_FIXES: tuple[tuple[str, str, int, str], ...] = (
    (
        "group_members",
        "user_id",
        20,
        "ALTER TABLE group_members ALTER COLUMN user_id TYPE VARCHAR(20) USING user_id::VARCHAR(20)",
    ),
)


async def _reconcile_column_types(conn) -> None:
    """
    Corectează lungimea unei coloane VARCHAR existente dacă nu se potrivește
    cu lungimea așteptată din `_SCHEMA_TYPE_FIXES`.

    Idempotentă la fel ca `_reconcile_schema_gaps`: citește lungimea curentă
    din `inspect()` și sare peste orice intrare deja corectă, deci rularea
    repetată la fiecare redeploy nu produce ALTER-uri inutile sau erori.

    Specifică PostgreSQL (`ALTER COLUMN ... TYPE ... USING ...`) — pe SQLite
    coloanele VARCHAR nu impun o lungime la nivel de motor (SQLite ignoră
    practic length-ul), deci trunchierea reprodusă în producție nu apare
    acolo, iar acest pas e omis intenționat pe SQLite, nu doar uitat.
    """
    if _IS_SQLITE:
        return

    from sqlalchemy import inspect, text

    for table_name, column_name, expected_length, alter_ddl in _SCHEMA_TYPE_FIXES:
        table_exists = await conn.run_sync(
            lambda sync_conn, _table=table_name: inspect(sync_conn).has_table(_table)
        )
        if not table_exists:
            continue

        columns = await conn.run_sync(
            lambda sync_conn, _table=table_name: {
                col["name"]: col["type"] for col in inspect(sync_conn).get_columns(_table)
            }
        )
        column_type = columns.get(column_name)
        if column_type is None:
            continue  # coloana lipsește complet — nu e treaba acestui pas

        current_length = getattr(column_type, "length", None)
        if current_length == expected_length:
            continue  # deja corectă, nimic de făcut

        logger.warning(
            "Tip de coloană greșit detectat: %s.%s are lungimea %s, se așteaptă %s — se aplică reconciliere.",
            table_name,
            column_name,
            current_length,
            expected_length,
        )
        await conn.execute(text(alter_ddl))
        logger.info(
            "Reconciliere de tip aplicată cu succes: %s.%s -> VARCHAR(%s)",
            table_name,
            column_name,
            expected_length,
        )


async def init_db() -> None:
    """
    Creează schema la pornire, dacă nu există deja, apoi repară găuri de
    schemă cunoscute pe tabele deja existente (vezi `_reconcile_schema_gaps`).

    Notă arhitecturală: pentru acest proiect (dezvoltare solo, fără terminal
    local, deploy prin GitHub Actions/Render) `create_all()` + reconciliere
    explicită sunt alese deliberat în locul migrațiilor Alembic — schema e
    mică, iar Alembic ar adăuga o etapă manuală (generare + rulare migrație)
    greu de dus dintr-un workflow bazat exclusiv pe GitHub web UI. Dacă
    schema începe să evolueze des (mai multe coloane noi, redenumiri,
    schimbări de tip pe date existente), acesta e punctul la care merită
    migrat la Alembic — vezi comentariul de pe `_SCHEMA_RECONCILIATIONS`.
    """
    async with engine.begin() as conn:
        from ..models.group import Group  # noqa: F401
        from ..models.message import OfflineMessage  # noqa: F401
        from ..models.user import User  # noqa: F401

        await conn.run_sync(Base.metadata.create_all)
        await _reconcile_schema_gaps(conn)
        await _reconcile_column_types(conn)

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