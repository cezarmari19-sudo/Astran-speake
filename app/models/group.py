from datetime import datetime, timezone

from sqlalchemy import Boolean, CheckConstraint, Column, DateTime, ForeignKey, Index, String, Table
from sqlalchemy.orm import Mapped, mapped_column, validates

from ..core.config import get_settings
from ..core.database import Base
from .validators import validate_id_format

_settings = get_settings()

# ondelete="CASCADE" pe ambele FK — dacă grupul sau utilizatorul e șters,
# rândul de membership dispare automat, fără eroare de integritate.
# Index separat pe user_id: PK-ul compus (group_id, user_id) indexează
# eficient căutări pe group_id, dar NU pe user_id singur (nu e coloana din
# stânga) — fără acest index, ștergerea unui user ar scana tot tabelul ca
# să-i găsească membership-urile de eliminat.
group_members = Table(
    "group_members",
    Base.metadata,
    Column("group_id", String(20), ForeignKey("groups.group_id", ondelete="CASCADE"), primary_key=True),
    Column("user_id", String(20), ForeignKey("users.full_id", ondelete="CASCADE"), primary_key=True),
    Column("is_admin", Boolean, nullable=False, default=False),
    Column("can_send", Boolean, nullable=False, default=True),
    Index("ix_group_members_user_id", "user_id"),
)


class Group(Base):
    """Grupuri cu control granular al permisiunilor.
    Admin poate restricționa cine trimite mesaje."""

    __tablename__ = "groups"
    __table_args__ = (
        CheckConstraint(f"length(group_id) = {_settings.full_id_length}", name="ck_groups_group_id_length"),
        CheckConstraint(
            f"display_id = substr(group_id, 1, {_settings.display_id_length})",
            name="ck_groups_display_id_is_prefix",
        ),
    )

    group_id: Mapped[str] = mapped_column(String(20), primary_key=True)
    display_id: Mapped[str] = mapped_column(String(7), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    admin_id: Mapped[str] = mapped_column(
        String(20), ForeignKey("users.full_id", ondelete="CASCADE"), nullable=False, index=True
    )
    only_admin_can_send: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )

    @validates("group_id")
    def _validate_group_id(self, key: str, value: str) -> str:
        return validate_id_format(value, expected_length=_settings.full_id_length, field_name="group_id")

    def __repr__(self) -> str:
        return f"<Group display_id={self.display_id!r} name={self.name!r}>"