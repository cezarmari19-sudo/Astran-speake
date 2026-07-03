from datetime import datetime, timezone

from sqlalchemy import CheckConstraint, DateTime, String, Text
from sqlalchemy.orm import Mapped, mapped_column, validates

from ..core.config import get_settings
from ..core.database import Base
from .validators import validate_id_format

_settings = get_settings()


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        # Backstop la nivel de DB, independent de orice cod ORM — length()
        # și substr() sunt portabile identic pe SQLite (dev) și Postgres (prod).
        CheckConstraint(f"length(full_id) = {_settings.full_id_length}", name="ck_users_full_id_length"),
        CheckConstraint(
            f"display_id = substr(full_id, 1, {_settings.display_id_length})",
            name="ck_users_display_id_is_prefix",
        ),
    )

    full_id: Mapped[str] = mapped_column(String(20), primary_key=True, index=True)
    display_id: Mapped[str] = mapped_column(String(7), nullable=False, index=True)
    username: Mapped[str] = mapped_column(String(10), nullable=False, default="Anonim")
    public_key: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    last_seen: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )

    @validates("full_id")
    def _validate_full_id(self, key: str, value: str) -> str:
        return validate_id_format(value, expected_length=_settings.full_id_length, field_name="full_id")

    def __repr__(self) -> str:
        # Niciodată full_id complet în repr/loguri — doar display_id, care
        # e oricum public.
        return f"<User display_id={self.display_id!r} username={self.username!r}>"