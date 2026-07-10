"""
app/middleware/rate_limiter.py

In-memory, fără dependențe externe — coerent cu restul arhitecturii
single-process (ConnectionManager ține conexiunile WebSocket tot doar în
RAM, deci procesul rulează oricum cu un singur worker Uvicorn).

Două limitatoare:
- `rate_limiter` (global, din main.py) — plasă de siguranță generală.
- `strict_limiter` — de aplicat explicit cu Depends(strict_rate_limit) pe
  /ws/{full_id}, /messages/send, /groups/create, /groups/join,
  /users/resolve, /users/me (DELETE). Nu fiindcă full_id (62^20 combinații) ar fi ghicibil prin
  brute-force — e computațional imposibil — ci fiindcă fiecare din aceste
  apeluri atinge DB-ul, și fără o limită separată cineva poate bombarda
  baza de date mult mai des decât orice utilizator legitim ar avea motiv.

IMPORTANT: pentru ca IP-ul văzut aici să fie al clientului real, nu al
proxy-ului Render, Procfile/render.yaml trebuie să pornească Uvicorn cu
--proxy-headers --forwarded-allow-ips='*' (vezi nota de mai jos în chat).
Fără asta, toți utilizatorii ajung sub aceeași cheie, iar limita devine
o resursă comună, nu una per-atacator.
"""
from __future__ import annotations

import logging
from collections import defaultdict, deque
from datetime import datetime, timezone

from fastapi import HTTPException, Request, status

from ..core.config import get_settings

logger = logging.getLogger(__name__)


class RateLimiter:
    """Fereastră glisantă per cheie, ținută în memorie.

    `deque` în loc de `list`: timestamp-urile sunt mereu adăugate crescător,
    deci cele expirate sunt mereu la capătul stâng — `popleft()` e O(1).
    Varianta veche reconstruia o listă nouă prin filtrare la FIECARE
    request, O(n) pe toată istoria ferestrei.

    Cheile golite sunt șterse din dicționar automat, amortizat, direct din
    `hit()` — fără asta, fiecare IP unic văzut vreodată rămâne în memorie
    la nesfârșit (memory leak lent pe un proces care rulează săptămâni pe
    Render fără restart). Nu depinde de niciun job extern care ar putea fi
    uitat la integrare.
    """

    __slots__ = ("_max_requests", "_window_seconds", "_buckets", "_hits_since_sweep", "_sweep_every")

    def __init__(self, max_requests: int, window_seconds: int, *, sweep_every: int = 1000) -> None:
        if max_requests <= 0 or window_seconds <= 0:
            raise ValueError("max_requests și window_seconds trebuie să fie valori pozitive")
        self._max_requests = max_requests
        self._window_seconds = window_seconds
        self._buckets: dict[str, deque[float]] = defaultdict(deque)
        self._hits_since_sweep = 0
        self._sweep_every = sweep_every

    def hit(self, key: str) -> tuple[bool, int]:
        """Înregistrează o cerere pentru `key`. Returnează (permis, retry_after_secunde).

        Sincron, fără I/O — sigur de apelat din event loop-ul asyncio: nu
        există niciun `await` între citirea și scrierea bucket-ului, deci
        nicio altă coroutină nu poate întrerupe operația la mijloc.
        """
        now = datetime.now(timezone.utc).timestamp()
        cutoff = now - self._window_seconds
        bucket = self._buckets[key]

        while bucket and bucket[0] <= cutoff:
            bucket.popleft()

        if len(bucket) >= self._max_requests:
            retry_after = max(int(bucket[0] + self._window_seconds - now) + 1, 1)
            return False, retry_after

        bucket.append(now)

        self._hits_since_sweep += 1
        if self._hits_since_sweep >= self._sweep_every:
            self._sweep_empty_keys()

        return True, 0

    def _sweep_empty_keys(self) -> None:
        self._hits_since_sweep = 0
        empty = [k for k, v in self._buckets.items() if not v]
        for k in empty:
            del self._buckets[k]
        if empty:
            logger.debug("Rate limiter: %d chei inactive eliminate din memorie", len(empty))

    async def check(self, request: Request) -> None:
        """Folosit direct ca dependency FastAPI sau din middleware-ul HTTP
        global — ridică 429 cu header Retry-After dacă limita e depășită."""
        ip = request.client.host if request.client else "unknown"
        allowed, retry_after = self.hit(ip)
        if not allowed:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Prea multe cereri. Încearcă din nou mai târziu.",
                headers={"Retry-After": str(retry_after)},
            )

    @property
    def tracked_keys(self) -> int:
        """Diagnosticare/teste — câte chei (IP-uri) sunt urmărite acum."""
        return len(self._buckets)


_settings = get_settings()

rate_limiter = RateLimiter(
    max_requests=_settings.rate_limit_default_max_requests,
    window_seconds=_settings.rate_limit_default_window_seconds,
)

strict_limiter = RateLimiter(
    max_requests=_settings.rate_limit_strict_max_requests,
    window_seconds=_settings.rate_limit_strict_window_seconds,
)


async def strict_rate_limit(request: Request) -> None:
    """Dependency FastAPI — adaug-o explicit pe rutele sensibile, ex.:
    `@router.post("/resolve", dependencies=[Depends(strict_rate_limit)])`."""
    await strict_limiter.check(request)