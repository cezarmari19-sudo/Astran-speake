# app/services/identity.py  (mutat din app/api/identity.py — conținut identic)
"""
Verificare de proprietate a identității: confirmă că o pereche (id, username)
aparține aceluiași utilizator înregistrat.
"""
import hmac
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from ..models.user import User


async def verify_owner(db: AsyncSession, full_id: str, username: str) -> User | None:
    user = await db.get(User, full_id)
    if user is None:
        return None
    if not hmac.compare_digest(
        user.username.encode("utf-8"), username.strip().encode("utf-8")
    ):
        return None
    return user


async def resolve_by_display_id(db: AsyncSession, display_id: str, username: str) -> User | None:
    result = await db.execute(select(User).where(User.display_id == display_id))
    for user in result.scalars().all():
        if hmac.compare_digest(user.username.encode("utf-8"), username.strip().encode("utf-8")):
            return user
    return None