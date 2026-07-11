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
 *   acel endpoint a fost eliminat din motive de securitate)
 * - POST /messages/send   cere sender_username (obligatoriu)
 * - POST /groups/create   creează grup, admin devine primul membru
 * - POST /groups/join     cere display_id (7 caractere) + numele EXACT al grupului
 * - POST /messages/group/send   fan-out: un payload criptat separat per membru
 * - WS   /ws/{full_id}?username=   cere username ca query param obligatoriu
 *
 * Mesajele de eroare aruncate de acest modul NU sunt traduse aici — sunt
 * mesaje tehnice/de diagnostic (pentru console.error/log). Ecranele
 * consumatoare (WelcomeScreen, ChatsScreen, ChatScreen, GroupsScreen,
 * GroupChatScreen) disting tipul de eroare (ApiValidationError vs
 * ApiRequestError) și afișează mesaje traduse corespunzătoare prin
 * useTranslation() — separarea e intenționată (SRP): acest strat nu are
 * acces la limba activă a UI-ului și nu trebuie să aibă.
 */

// ─── Configurare ────────────────────────────────────────────────
// URL-ul serverului vine din app.json → extra (setat la build-time), cu
// fallback la instanța oficială Astran. Cine face fork din acest repo
// își pune propriul URL în app.json — fără să atingă acest fișier — și
// nu lovește accidental (sau intenționat) serverul original al proiectului.
import Constants from 'expo-constants';

const HTTP_BASE_URL = Constants.expoConfig?.extra?.httpBaseUrl ?? 'https://astran-speake.onrender.com';
const WS_BASE_URL = Constants.expoConfig?.extra?.wsBaseUrl ?? 'wss://astran-speake.onrender.com';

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

  // 204 No Content (ex: DELETE /users/me) — nu există body de parsat, iar
  // JSON.parse('') ar arunca eroare falsă de "server indisponibil". Un
  // răspuns gol e valid doar dacă res.ok; altfel tratăm ca eroare mai jos.
  if (raw.length === 0) {
    if (res.ok) return null;
    throw new ApiRequestError(`Eroare HTTP ${res.status}`, res.status);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    // Render cold-start sau eroare 502/503 care returnează HTML în loc
    // de JSON — distinct de o eroare API reală, deci mesaj distinct.
    throw new ApiRequestError(
      `Server indisponibil (${res.status}). Așteaptă ~30s și încearcă din nou.`,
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

const deleteJson = (path, body, retryOptions) =>
  fetchWithRetry(
    `${HTTP_BASE_URL}${path}`,
    {
      method: 'DELETE',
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
 * Ambele sunt obligatorii pe server — fără username, oricine cu cele 7
 * caractere ar putea obține full_id-ul oricui.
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

/**
 * Șterge definitiv identitatea de pe server. Apelată din resetAllData()
 * (vezi stocare.js) ÎNAINTE de ștergerea locală din SecureStore — dacă am
 * șterge local întâi și cererea de rețea ar eșua, am pierde fullId-ul și
 * n-am mai putea cere ștergerea de pe server niciodată.
 *
 * Autentificare: doar fullId (singurul secret real din sistem, la fel ca
 * la WebSocket și sendMessage — nu există parolă separată). Fără retry
 * automat aici: dacă prima încercare eșuează din motive de rețea,
 * resetAllData() decide explicit ce face mai departe (vezi acolo), nu
 * vrem 3 reîncercări silențioase care întârzie un flux pe care userul îl
 * așteaptă să fie rapid.
 */
export const deleteAccount = async (fullId) => {
  assert(isValidFullId(fullId), 'fullId invalid pentru ștergere cont');

  return deleteJson(
    '/users/me',
    { full_id: fullId },
    { retries: 1 }
  );
};

// ─── API: mesagerie 1-la-1 ──────────────────────────────────────────
/**
 * Trimite un mesaj criptat. `senderUsername` e obligatoriu — folosit de
 * server pentru verificarea proprietarului, nu doar cosmetic.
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

// ─── API: grupuri ───────────────────────────────────────────────────
/**
 * Creează un grup nou. `adminUsername` e verificat de server exact ca la
 * mesaje 1-la-1 — dovedește proprietatea identității care creează grupul.
 */
export const createGroup = async ({ adminId, adminUsername, name, onlyAdminCanSend = false }) => {
  assert(isValidFullId(adminId), 'adminId invalid');
  assert(isValidUsername(adminUsername), 'adminUsername invalid');
  assert(
    typeof name === 'string' && name.trim().length >= 3 && name.trim().length <= 100,
    'Numele grupului trebuie să aibă între 3 și 100 de caractere'
  );

  return postJson('/groups/create', {
    admin_id: adminId,
    admin_username: adminUsername.trim(),
    name: name.trim(),
    only_admin_can_send: !!onlyAdminCanSend,
  });
};

/**
 * Alătură-te unui grup existent prin display_id (7 caractere) + numele
 * EXACT al grupului — aceeași protecție împotriva coliziunilor de prefix
 * ca la adăugarea unui contact individual (vezi findUser).
 */
export const joinGroup = async ({ userId, userUsername, groupDisplayId, groupName }) => {
  assert(isValidFullId(userId), 'userId invalid');
  assert(isValidUsername(userUsername), 'userUsername invalid');
  assert(isValidDisplayId(groupDisplayId), 'groupDisplayId trebuie să aibă exact 7 caractere alfanumerice');
  assert(
    typeof groupName === 'string' && groupName.trim().length >= 3,
    'groupName invalid'
  );

  return postJson('/groups/join', {
    user_id: userId,
    user_username: userUsername.trim(),
    group_display_id: groupDisplayId,
    group_name: groupName.trim(),
  });
};

/**
 * Trimite un mesaj de grup: `deliveries` conține un payload criptat SEPARAT
 * pentru fiecare membru (criptat de apelant cu cheia publică a acelui
 * membru — vezi GroupChatScreen.js). Acest strat NU criptează nimic, doar
 * transportă payload-urile deja criptate către server.
 *
 * Validarea de duplicate oglindește exact regula de pe server
 * (SendGroupMessageRequest.validate_no_duplicate_recipients) — fail-fast
 * local pe un bug de programare evident, fără să aștepte round-trip-ul
 * ca server-ul să-l respingă.
 */
export const sendGroupMessage = async ({ senderId, senderUsername, groupId, deliveries }) => {
  assert(isValidFullId(senderId), 'senderId invalid');
  assert(isValidFullId(groupId), 'groupId invalid');
  assert(isValidUsername(senderUsername), 'senderUsername invalid');
  assert(Array.isArray(deliveries) && deliveries.length > 0, 'deliveries nu poate fi gol');

  const recipientIds = deliveries.map((d) => d.recipientId);
  assert(
    new Set(recipientIds).size === recipientIds.length,
    'deliveries conține recipientId duplicat'
  );

  for (const delivery of deliveries) {
    assert(isValidFullId(delivery.recipientId), `recipientId invalid în deliveries: ${delivery.recipientId}`);
    assert(
      typeof delivery.encryptedPayload === 'string' && delivery.encryptedPayload.length > 0,
      'encryptedPayload lipsă într-o intrare din deliveries'
    );
  }

  return postJson('/messages/group/send', {
    sender_id: senderId,
    sender_username: senderUsername.trim(),
    group_id: groupId,
    deliveries: deliveries.map((d) => ({
      recipient_id: d.recipientId,
      encrypted_payload: d.encryptedPayload,
    })),
    message_type: 'text',
  });
};

// ─── WebSocket ──────────────────────────────────────────────────────
/**
 * Wrapper subțire peste WebSocket nativ. Extras ca funcție dedicată (nu
 * doar `new WebSocket(...)` inline la apelant) ca detaliile de protocol —
 * query param `username` obligatoriu, parsing JSON defensiv — să trăiască
 * într-un singur loc, testabil izolat de ecranele UI.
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