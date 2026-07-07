from datetime import datetime, timezone, timedelta
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from ..models.message import OfflineMessage
from ..services.connection_manager import manager
from ..core.config import get_settings

settings = get_settings()


async def deliver_or_queue(
    db: AsyncSession,
    sender_id: str,
    recipient_id: str,
    encrypted_payload: str,
    message_type: str = "text",
    group_id: str | None = None,
) -> dict:
    """
    Livrează un mesaj 1-la-1 dacă destinatarul e conectat prin WebSocket,
    altfel îl pune în coada offline (OfflineMessage), cu expirare automată.

    `group_id` opțional: prezent doar când acest apel face parte dintr-un
    fan-out de grup (vezi `deliver_group_message` mai jos) — inclus în
    payload-ul livrat clientului ca să poată ruta mesajul primit către
    conversația de grup corectă, nu către un chat 1-la-1 cu expeditorul.
    Absent (None) pentru mesaje 1-la-1 obișnuite — comportament identic cu
    cel dinainte de introducerea suportului de grup.
    """
    payload = {
        "type": "message",
        "sender_id": sender_id,
        "payload": encrypted_payload,
        "message_type": message_type,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    if group_id is not None:
        payload["group_id"] = group_id

    delivered = await manager.send_to(recipient_id, payload)

    if delivered:
        return {"status": "delivered", "queued": False}

    expires_at = datetime.now(timezone.utc) + timedelta(days=settings.message_expiry_days)
    msg = OfflineMessage(
        sender_id=sender_id,
        recipient_id=recipient_id,
        encrypted_payload=encrypted_payload,
        message_type=message_type,
        expires_at=expires_at,
        group_id=group_id,
    )
    db.add(msg)
    await db.flush()
    return {"status": "queued", "queued": True, "expires_at": expires_at.isoformat()}


async def deliver_group_message(
    db: AsyncSession,
    sender_id: str,
    deliveries: list[dict],
    message_type: str = "text",
    group_id: str = "",
) -> dict:
    """
    Distribuie un mesaj de grup către mai mulți destinatari, reutilizând
    `deliver_or_queue` per-membru — nu duplică logica de livrare/queue,
    doar o orchestrează pe o listă.

    Design deliberat (vezi discuția de arhitectură): serverul NU criptează
    și NU deține nicio cheie de grup — clientul mobil a criptat deja
    separat mesajul pentru fiecare destinatar (payload diferit per membru,
    cu cheia publică a acelui membru), exact ca la un mesaj 1-la-1 obișnuit.
    Din perspectiva serverului, acest apel e literalmente N livrări 1-la-1
    independente — zero cunoaștere suplimentară, zero cod de criptare nou.

    `deliveries`: listă de dict-uri {"recipient_id": str, "encrypted_payload": str},
    câte unul per membru al grupului (exclusiv expeditorul însuși — clientul
    nu-și trimite sieși propriul mesaj).

    Eșecul livrării către UN membru nu oprește livrarea către ceilalți —
    fiecare `deliver_or_queue` e independent; erorile parțiale sunt raportate
    în rezultat, nu ascunse și nu propagate ca excepție care ar anula toată
    operația pentru membrii care ar fi reușit.
    """
    results: list[dict] = []

    for delivery in deliveries:
        recipient_id = delivery["recipient_id"]
        encrypted_payload = delivery["encrypted_payload"]

        outcome = await deliver_or_queue(
            db=db,
            sender_id=sender_id,
            recipient_id=recipient_id,
            encrypted_payload=encrypted_payload,
            message_type=message_type,
            group_id=group_id,
        )
        results.append({"recipient_id": recipient_id, **outcome})

    delivered_count = sum(1 for r in results if r["status"] == "delivered")
    queued_count = sum(1 for r in results if r["status"] == "queued")

    return {
        "status": "sent",
        "total_recipients": len(deliveries),
        "delivered_count": delivered_count,
        "queued_count": queued_count,
        "results": results,
    }


async def flush_offline_queue(db: AsyncSession, full_id: str) -> int:
    result = await db.execute(
        select(OfflineMessage)
        .where(OfflineMessage.recipient_id == full_id)
        .where(OfflineMessage.delivered == False)  # noqa: E712
        .order_by(OfflineMessage.created_at)
    )
    messages = result.scalars().all()
    delivered_count = 0

    for msg in messages:
        payload = {
            "type": "message",
            "sender_id": msg.sender_id,
            "payload": msg.encrypted_payload,
            "message_type": msg.message_type,
            "timestamp": msg.created_at.isoformat(),
            "was_queued": True,
        }
        if msg.group_id is not None:
            payload["group_id"] = msg.group_id

        success = await manager.send_to(full_id, payload)
        if success:
            await db.delete(msg)
            delivered_count += 1

    # FIX BUG 3: commit după ștergere — fără asta mesajele revin la reconectare
    if delivered_count > 0:
        await db.commit()

    return delivered_count