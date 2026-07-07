from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from ..core.database import Base


class OfflineMessage(Base):
    """Coadă temporară pentru mesaje când destinatarul e offline.
    ȘTERS IMEDIAT după livrare sau după 14 zile — Zero-Knowledge garantat."""

    __tablename__ = "offline_messages"
    __table_args__ = (
        CheckConstraint("message_type IN ('text', 'signal')", name="ck_offline_messages_message_type"),
        # services/delivery.flush_offline_queue filtrează mereu pe
        # (recipient_id, delivered) împreună — index compus, nu două separate.
        Index("ix_offline_messages_recipient_pending", "recipient_id", "delivered"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    sender_id: Mapped[str] = mapped_column(
        String(20), ForeignKey("users.full_id", ondelete="CASCADE"), nullable=False, index=True
    )
    recipient_id: Mapped[str] = mapped_column(
        String(20), ForeignKey("users.full_id", ondelete="CASCADE"), nullable=False
        # fără index=True separat aici — indexul compus de mai sus îl acoperă
        # deja (recipient_id e prima coloană → regula "leftmost prefix").
    )
    encrypted_payload: Mapped[str] = mapped_column(Text, nullable=False)
    message_type: Mapped[str] = mapped_column(String(10), nullable=False, default="text")
    delivered: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Opțională (NULL = mesaj 1-la-1 obișnuit, comportament neschimbat).
    # FK către groups.group_id cu SET NULL (nu CASCADE): dacă un grup e
    # șters, mesajele offline încă în coadă pentru foștii membri nu trebuie
    # să dispară silențios — rămân livrabile ca mesaje "orfane" de grup,
    # iar clientul decide cum le afișează (sau pur și simplu expiră normal
    # prin `expires_at`, ca orice alt mesaj).
    group_id: Mapped[Optional[str]] = mapped_column(
        String(20), ForeignKey("groups.group_id", ondelete="SET NULL"), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    # index=True: cleanup_expired_messages rulează la fiecare 6h un DELETE
    # filtrat exact pe expires_at — fără index, scanare completă a tabelului.
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)

    def __repr__(self) -> str:
        return f"<OfflineMessage id={self.id} recipient={self.recipient_id[:7]}… delivered={self.delivered}>"