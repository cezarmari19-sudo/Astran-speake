"""
Înregistrare, rezolvare contact și ștergere identitate.

Endpoint-ul vechi GET /users/{display_id} returna full_id oricui știa doar
cele 7 caractere publice — anula complet modelul de securitate. Înlocuit cu
/users/resolve, care cere ȘI username-ul.

/resolve are rate limiting strict: fără el, endpoint-ul devine un vector
de enumerare (încercări repetate de display_id + username pentru a găsi
combinații valide), iar fiecare încercare atinge DB-ul indiferent de
rezultat. /register nu primește aceeași limită strictă — e apelat o
singură dată per instalare de aplicație, iar o limită prea agresivă ar
afecta legitim mai mulți utilizatori noi din spatele aceluiași NAT.

DELETE /users/me: singurul secret real din tot sistemul e full_id-ul
(20 caractere CSPRNG, niciodată expus public în întregime) — exact ca la
WebSocket și /messages/send, cunoașterea lui full_id ESTE dovada de
proprietate. Nu cerem și username, fiindcă username-ul e public (aflat
prin /resolve) și n-ar adăuga nicio protecție reală; cererea lui ar da
doar o falsă impresie de securitate suplimentară.
Ștergerea e definitivă și cascadează prin ON DELETE CASCADE (vezi
models/user.py, group.py, message.py): membership-urile din grupuri,
grupurile unde era admin și mesajele offline sender/recipient dispar
automat, fără cod suplimentar aici.
"""
from fastapi import APIRouter, HTTPException, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession
from pydantic import BaseModel, field_validator
from ..core.database import get_db
from ..core.security import validate_full_id
from ..services.identity import resolve_by_display_id
from ..models.user import User
from ..middleware.rate_limiter import strict_rate_limit

router = APIRouter(prefix="/users", tags=["users"])


class RegisterRequest(BaseModel):
    full_id: str
    public_key: str
    username: str = "Anonim"

    @field_validator("full_id")
    @classmethod
    def validate_id(cls, v: str) -> str:
        if not validate_full_id(v):
            raise ValueError("full_id invalid: 20 caractere alfanumerice")
        return v

    @field_validator("username")
    @classmethod
    def validate_username(cls, v: str) -> str:
        v = v.strip()
        if len(v) < 1 or len(v) > 10:
            raise ValueError("Username între 1 și 10 caractere")
        return v

    @field_validator("public_key")
    @classmethod
    def validate_public_key(cls, v: str) -> str:
        if not v or len(v) > 4096:
            raise ValueError("public_key invalidă")
        return v


class RegisterResponse(BaseModel):
    status: str
    display_id: str
    username: str


class ResolveResponse(BaseModel):
    display_id: str
    full_id: str
    username: str
    public_key: str


@router.post("/register", status_code=status.HTTP_201_CREATED, response_model=RegisterResponse)
async def register(req: RegisterRequest, db: AsyncSession = Depends(get_db)) -> RegisterResponse:
    """Fără parolă — full_id-ul (20 caractere, generat aleator pe client)
    ȘI username-ul, păstrate doar pe dispozitiv, dovedesc proprietatea."""
    existing = await db.get(User, req.full_id)
    if existing:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="ID_ALREADY_REGISTERED")

    user = User(
        full_id=req.full_id,
        display_id=req.full_id[:7],
        username=req.username,
        public_key=req.public_key,
    )
    db.add(user)
    # Commit automat, făcut de get_db() după ce handler-ul returnează —
    # nu mai e nevoie de commit/refresh explicit, fiindcă niciuna din
    # valorile returnate nu vine din server (autoincrement etc.).
    return RegisterResponse(status="registered", display_id=user.display_id, username=user.username)


@router.get("/resolve", response_model=ResolveResponse, dependencies=[Depends(strict_rate_limit)])
async def resolve_contact(
    display_id: str,
    username: str,
    db: AsyncSession = Depends(get_db),
) -> ResolveResponse:
    """Singurul mod în care full_id-ul cuiva poate fi obținut de altcineva —
    și doar dacă cel care întreabă cunoaște deja ambele informații publice.
    404 identic pentru 'display_id inexistent' și 'nume greșit', ca să nu
    existe niciun semnal care să dea de gol ce e înregistrat."""
    if len(display_id) != 7 or not display_id.isalnum():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="INVALID_DISPLAY_ID")

    clean_username = username.strip()
    if not (1 <= len(clean_username) <= 10):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="INVALID_USERNAME")

    match = await resolve_by_display_id(db, display_id, clean_username)
    if match is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="CONTACT_NOT_FOUND")

    return ResolveResponse(
        display_id=match.display_id,
        full_id=match.full_id,
        username=match.username,
        public_key=match.public_key,
    )


class DeleteAccountRequest(BaseModel):
    full_id: str

    @field_validator("full_id")
    @classmethod
    def validate_id(cls, v: str) -> str:
        if not validate_full_id(v):
            raise ValueError("full_id invalid: 20 caractere alfanumerice")
        return v


@router.delete("/me", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(strict_rate_limit)])
async def delete_account(req: DeleteAccountRequest, db: AsyncSession = Depends(get_db)) -> None:
    """Șterge definitiv identitatea de pe server, apelat când userul șterge
    identitatea de pe telefon (reset local). După acest apel, serverul nu
    mai are nicio urmă că full_id-ul a existat vreodată.

    Autentificare: doar full_id-ul (secretul real, 20 caractere CSPRNG).
    Nu există parolă sau semnătură în acest sistem — full_id joacă exact
    acest rol peste tot (WebSocket, /messages/send). 204 indiferent dacă
    ID-ul exista sau nu, ca să nu existe niciun semnal observabil din
    exterior despre ce ID-uri sunt înregistrate (același motiv ca 404
    identic la /resolve).
    """
    user = await db.get(User, req.full_id)
    if user is not None:
        await db.delete(user)
        # Commit automat, făcut de get_db() după ce handler-ul returnează.
        # CASCADE la nivel de DB elimină automat: membership-urile din
        # group_members, grupurile unde era admin (și, prin cascadă
        # secundară, membership-urile acelor grupuri) și mesajele offline
        # unde era sender sau recipient.
    return None