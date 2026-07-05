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

      const isClientError = err instanceof ApiRequestError && err.status >= 400 && err.status