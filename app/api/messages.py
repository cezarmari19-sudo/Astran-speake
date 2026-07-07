"""
Trimitere mesaj criptat E2EE. Serverul primește doar payload deja criptat —
nu poate citi conținutul niciunui mesaj.

Vechiul request accepta orice sender_id cu format valid, fără verificare —
oricine putea trimite mesaje care păreau să vină de la altcineva.
"""
from fastapi import APIRouter, HTTPException, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from pydantic import BaseModel, field_validator, model_validator
from ..core.database import get_db
from ..core.security import validate_full_id
from ..services.identity import verify_owner
from ..services.delivery import deliver_or_queue, deliver_group_message
from ..models.user import User
from ..models.group import Group, group_members
from ..middleware.rate_limiter import strict_rate_limit

router = APIRouter(prefix="/messages", tags=["messages"])


class SendMessageRequest(BaseModel):
    sender_id: str
    sender_username: str
    recipient_id: str
    encrypted_payload: str
    message_type: str = "text"

    @field_validator("sender_id", "recipient_id")
    @classmethod
    def validate_ids(cls, v: str) -> str:
        if not validate_full_id(v):
            raise ValueError("ID invalid")
        return v

    @field_validator("sender_username")
    @classmethod
    def validate_username(cls, v: str) -> str:
        v = v.strip()
        if len(v) < 1 or len(v) > 10:
            raise ValueError("sender_username invalid")
        return v

    @field_validator("message_type")
    @classmethod
    def validate_type(cls, v: str) -> str:
        if v not in ("text", "signal"):
            raise ValueError("message_type trebuie să fie 'text' sau 'signal'")
        return v

    @field_validator("encrypted_payload")
    @classmethod
    def validate_payload(cls, v: str) -> str:
        if not v:
            raise ValueError("encrypted_payload gol")
        return v


class GroupDelivery(BaseModel):
    """Un singur payload criptat, destinat unui singur membru al grupului.

    Clientul criptează separat mesajul pentru fiecare membru (cu cheia
    publică a acelui membru) — serverul nu vede niciodată textul clar și
    nu deține nicio cheie de grup partajată (vezi decizia de arhitectură
    din delivery.py: fan-out la nivel de client, nu criptare simetrică
    de grup pe server)."""

    recipient_id: str
    encrypted_payload: str

    @field_validator("recipient_id")
    @classmethod
    def validate_recipient(cls, v: str) -> str:
        if not validate_full_id(v):
            raise ValueError("recipient_id invalid")
        return v

    @field_validator("encrypted_payload")
    @classmethod
    def validate_payload(cls, v: str) -> str:
        if not v:
            raise ValueError("encrypted_payload gol")
        return v


class SendGroupMessageRequest(BaseModel):
    sender_id: str
    sender_username: str
    group_id: str
    deliveries: list[GroupDelivery]
    message_type: str = "text"

    @field_validator("sender_id", "group_id")
    @classmethod
    def validate_ids(cls, v: str) -> str:
        if not validate_full_id(v):
            raise ValueError("ID invalid")
        return v

    @field_validator("sender_username")
    @classmethod
    def validate_username(cls, v: str) -> str:
        v = v.strip()
        if len(v) < 1 or len(v) > 10:
            raise ValueError("sender_username invalid")
        return v

    @field_validator("message_type")
    @classmethod
    def validate_type(cls, v: str) -> str:
        if v not in ("text", "signal"):
            raise ValueError("message_type trebuie să fie 'text' sau 'signal'")
        return v

    @field_validator("deliveries")
    @classmethod
    def validate_deliveries_nonempty(cls, v: list[GroupDelivery]) -> list[GroupDelivery]:
        if not v:
            raise ValueError("deliveries nu poate fi gol")
        return v

    @model_validator(mode="after")
    def validate_no_duplicate_recipients(self) -> "SendGroupMessageRequest":
        # Un client corect nu ar trimite niciodată duplicate, dar validăm
        # explicit — altfel un `deliveries` cu recipient_id repetat ar
        # cauza livrare dublă a aceluiași mesaj către același membru,
        # fără nicio eroare vizibilă care să semnaleze bug-ul.
        recipient_ids = [d.recipient_id for d in self.deliveries]
        if len(recipient_ids) != len(set(recipient_ids)):
            raise ValueError("deliveries conține recipient_id duplicat")
        return self


@router.post("/send")
async def send_message(req: SendMessageRequest, db: AsyncSession = Depends(get_db)):
    if req.sender_id == req.recipient_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="CANNOT_MESSAGE_SELF")

    sender = await verify_owner(db, req.sender_id, req.sender_username)
    if sender is None:
        # 401, nu 404 — nu confirmăm dacă sender_id există, doar că
        # perechea (id, username) prezentată nu e validă.
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="SENDER_NOT_VERIFIED")

    recipient = await db.get(User, req.recipient_id)
    if recipient is None:
        # Fără verificarea asta, trimiterea către un ID inexistent pica
        # cu 500 (violare foreign key) doar dacă destinatarul era offline —
        # inconsistent și netratat.
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="RECIPIENT_NOT_FOUND")

    return await deliver_or_queue(
        db=db,
        sender_id=req.sender_id,
        recipient_id=req.recipient_id,
        encrypted_payload=req.encrypted_payload,
        message_type=req.message_type,
    )


@router.post("/group/send", dependencies=[Depends(strict_rate_limit)])
async def send_group_message(req: SendGroupMessageRequest, db: AsyncSession = Depends(get_db)):
    """
    Trimite un mesaj criptat separat pentru fiecare membru al unui grup.

    Rate limiting strict (la fel ca /users/resolve și /groups/join): acest
    endpoint declanșează N livrări per apel (una per membru), deci
    potențialul de a fi folosit pentru spam sau flood e mai mare decât la
    /messages/send simplu — o limită mai relaxată aici ar anula practic
    protecția existentă pe restul sistemului.
    """
    sender = await verify_owner(db, req.sender_id, req.sender_username)
    if sender is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="SENDER_NOT_VERIFIED")

    group = await db.get(Group, req.group_id)
    if group is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="GROUP_NOT_FOUND")

    membership_result = await db.execute(
        select(group_members.c.user_id, group_members.c.can_send)
        .where(group_members.c.group_id == req.group_id)
    )
    memberships = {row.user_id: row.can_send for row in membership_result}

    sender_can_send = memberships.get(req.sender_id)
    if sender_can_send is None:
        # Expeditorul nu e deloc membru al grupului — nu doar restricționat.
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="NOT_A_GROUP_MEMBER")
    if not sender_can_send:
        # Membru, dar cu can_send=False (only_admin_can_send activ, iar
        # acest utilizator nu e admin) — 403, distinct de "nu e membru".
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="SEND_NOT_ALLOWED")

    # Validăm că fiecare destinatar din `deliveries` e membru REAL al
    # grupului — previne folosirea acestui endpoint ca mecanism de
    # trimitere 1-la-N către ID-uri arbitrare, care nu au nicio legătură
    # cu grupul respectiv (nu avem încredere în lista primită de la
    # client, o verificăm explicit față de group_members).
    invalid_recipients = [
        d.recipient_id for d in req.deliveries if d.recipient_id not in memberships
    ]
    if invalid_recipients:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail=f"RECIPIENTS_NOT_IN_GROUP: {', '.join(invalid_recipients)}",
        )

    return await deliver_group_message(
        db=db,
        sender_id=req.sender_id,
        deliveries=[d.model_dump() for d in req.deliveries],
        message_type=req.message_type,
        group_id=req.group_id,
    )