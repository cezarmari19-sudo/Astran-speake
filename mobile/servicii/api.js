/**
 * mobile/servicii/api.js
 *
 * Strat de acces la backend-ul Astran Speak. Toate funcțiile publice
 * validează formatul intrărilor înainte de rețea (fail-fast): o eroare de
 * format prinsă local costă 0ms, una lăsată să ajungă la server costă un
 * round-trip plus un mesaj HTTP 400 mai greu de interpretat de UI.
 *
 * Contractul cu backend-ul (verificat direct în app/api/*.py):
 * - GET  /users/resolve?display_id=&username=  (NU /users/{display_id} —
 *   acel endpoint a fost eliminat din motive de securitate, vezi
 *   app/api/users.py)
 * - POST /messages/send   cere sender_username (obligatoriu)
 * - WS   /ws/{full_id}?username=   cere username ca query param obligatoriu
 */

// ─── Configurare ────────────────────────────────────────────────
const HTTP_BASE_URL = 'https://astran-speake.onrender.com';
const WS_BASE_URL = 'wss://astran-speake.onrender.com';

const DEFAULT_RETRY_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 3000;

// ─── Erori dedicate (SRP: apelantul distinge tipul de eșec fără să
// parseze mesaje de string) ──────────────────────────────────────
export class ApiValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ApiValidationError';
  }
}

export class ApiRequestError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
  }
}

// ─── Validare pură, reutilizabilă (DRY: regulile de format trăiesc
// într-un singur loc, nu duplicate în fiecare funcție API) ────────
const isValidFullId = (v) => typeof v === 'string' && /^[a-z0-9]{20}$/.test(v);
const isValidDisplayId = (v) => typeof v === 'string' && /^[a-zA-Z0-9]{7}$/.test(v);
const isValidUsername = (v) => typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= 10;

const assert = (condition, message) => {
  if (!condition) throw new ApiValidationError(message);
};

// ─── HTTP: parsing + retry ────────────────────────────────────────
const parseResponse = async (res) => {
  const raw = await res.text();

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    // Render cold-start sau eroare 502/503 care returnează HTML în loc
    // de JSON — distinct de o eroare API reală, deci mesaj distinct.
    throw new ApiRequestError(
      `Server indisponibil (${res.status}). Te rugăm așteaptă ~30s și încearcă din nou.`,
      res.status
    );
  }

  if (!res.ok) {
    const detail = data?.detail;
    const message = Array.isArray(detail)
      ? detail.map((e) => e.msg || JSON.stringify(e)).join(', ')
      : typeof detail === 'string'
        ? detail
        : `Eroare HTTP ${res.status}`;
    throw new ApiRequestError(message, res.status);
  }

  return data;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Reîncearcă doar erorile care au șansă reală să se rezolve cu timpul
 * (5xx, timeout de rețea, cold-start Render). Erorile 4xx sunt ale
 * apelantului (validare, 404, 409 etc.) — reîncercarea lor ar fi muncă
 * irosită, fiindcă rezultatul e determinist, nu tranzitoriu.
 */
const fetchWithRetry = async (
  url,
  options = {},
  { retries = DEFAULT_RETRY_ATTEMPTS, delayMs = DEFAULT_RETRY_DELAY_MS } = {}
) => {
  let lastError;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(url, options);
      return await parseResponse(res);
    } catch (err) {
      lastError = err;

      const isClientError = err instanceof ApiRequestError && err.status >= 400 && err.status < 500;
      if (isClientError) throw err;

      if (attempt === retries - 1) break;
      await sleep(delayMs);
    }
  }

  throw lastError;
};

const postJson = (path, body, retryOptions) =>
  fetchWithRetry(
    `${HTTP_BASE_URL}${path}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    retryOptions
  );

// ─── API: identitate ──────────────────────────────────────────────
export const registerUser = async (fullId, publicKey, username) => {
  assert(isValidFullId(fullId), 'fullId trebuie să aibă exact 20 caractere alfanumerice');
  assert(typeof publicKey === 'string' && publicKey.length > 0, 'publicKey lipsă');
  assert(isValidUsername(username), 'username trebuie să aibă între 1 și 10 caractere');

  return postJson('/users/register', {
    full_id: fullId,
    public_key: publicKey,
    username: username.trim(),
  });
};

/**
 * Rezolvă un contact prin display_id (7 caractere publice) + username.
 * Ambele sunt obligatorii pe server (vezi comentariul din users.py: fără
 * username, oricine cu cele 7 caractere putea obține full_id-ul oricui —
 * exact vulnerabilitatea eliminată în auditul anterior).
 */
export const findUser = async (displayId, username) => {
  assert(isValidDisplayId(displayId), 'displayId trebuie să aibă exact 7 caractere alfanumerice');
  assert(isValidUsername(username), 'username trebuie să aibă între 1 și 10 caractere');

  const params = new URLSearchParams({
    display_id: displayId,
    username: username.trim(),
  });

  return fetchWithRetry(`${HTTP_BASE_URL}/users/resolve?${params.toString()}`);
};

// ─── API: mesagerie ────────────────────────────────────────────────
/**
 * Trimite un mesaj criptat. `senderUsername` e obligatoriu — folosit de
 * server pentru verify_owner() (vezi messages.py), nu doar cosmetic.
 *
 * Semnătură cu obiect named, nu parametri poziționali: elimină clasa de
 * bug "am inversat ordinea argumentelor" (ex: sender/recipient swapate),
 * care e ușor de comis exact fiindcă fullId-urile arată identic ca format.
 */
export const sendMessage = async ({ senderId, senderUsername, recipientId, encryptedPayload }) => {
  assert(isValidFullId(senderId), 'senderId invalid');
  assert(isValidFullId(recipientId), 'recipientId invalid');
  assert(isValidUsername(senderUsername), 'senderUsername invalid');
  assert(typeof encryptedPayload === 'string' && encryptedPayload.length > 0, 'encryptedPayload lipsă');
  assert(senderId !== recipientId, 'Nu poți trimite un mesaj către propriul id');

  return postJson('/messages/send', {
    sender_id: senderId,
    sender_username: senderUsername.trim(),
    recipient_id: recipientId,
    encrypted_payload: encryptedPayload,
    message_type: 'text',
  });
};

// ─── WebSocket ──────────────────────────────────────────────────────
/**
 * Wrapper subțire peste WebSocket nativ. Extras ca funcție dedicată (nu
 * doar `new WebSocket(...)` inline la apelant) ca detaliile de protocol —
 * query param `username` obligatoriu, parsing JSON defensiv — să trăiască
 * într-un singur loc, testabil izolat de ecranele UI.
 *
 * Returnează instanța WebSocket brută (nu o abstracție proprie de tip
 * "connection manager" cu reconectare automată): la acest stadiu al
 * proiectului, a introduce retry/backoff pe WS ar fi complexitate
 * prematură fără un caz de test clar. Dacă Render free-tier cold-start
 * devine o problemă recurentă în producție, acesta e punctul de extensie
 * natural — fără să rescriem apelanții din ChatScreen.js.
 */
export const connectWebSocket = ({ fullId, username, onMessage, onError, onClose, onOpen }) => {
  if (!isValidFullId(fullId)) {
    throw new ApiValidationError('fullId invalid pentru conexiune WebSocket');
  }
  if (!isValidUsername(username)) {
    throw new ApiValidationError('username invalid pentru conexiune WebSocket');
  }

  const params = new URLSearchParams({ username: username.trim() });
  const ws = new WebSocket(`${WS_BASE_URL}/ws/${fullId}?${params.toString()}`);

  ws.onopen = (e) => onOpen?.(e);

  ws.onmessage = (e) => {
    let parsed;
    try {
      parsed = JSON.parse(e.data);
    } catch {
      console.error('WS: mesaj primit nu e JSON valid:', e.data);
      return;
    }
    onMessage?.(parsed);
  };

  ws.onerror = (e) => {
    console.error('WS error:', e);
    onError?.(e);
  };

  ws.onclose = (e) => {
    console.log('WS închis, cod:', e.code, 'motiv:', e.reason);
    onClose?.(e);
  };

  return ws;
};
