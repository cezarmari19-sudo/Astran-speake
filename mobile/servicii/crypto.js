/**
 * mobile/servicii/crypto.js
 *
 * Strat criptografic E2EE: X25519 (ECDH) + XSalsa20-Poly1305 (nacl.box).
 *
 * Înlocuiește complet schema anterioară (SHA256 folosit ca "shared secret"),
 * care nu era criptografic validă — nu exista niciun mecanism prin care doi
 * participanți diferiți, cunoscând doar cheile publice reciproce, să ajungă
 * la același secret comun.
 *
 * Design:
 * - Fiecare funcție publică validează explicit intrările (lungime, tip)
 *   înainte de a atinge `nacl`, ca erorile să fie clare și localizate.
 * - Eșecul de decriptare aruncă `DecryptionError`, nu întoarce un string
 *   convențional — un apelant care uită să trateze eroarea nu poate afișa
 *   din greșeală un mesaj fals unui utilizator.
 * - Toate lungimile (cheie, nonce) vin din constantele `nacl.box.*Length`,
 *   nu din numere hardcodate — protocolul rămâne corect indiferent de
 *   versiunea exactă a bibliotecii tweetnacl.
 */
import nacl from 'tweetnacl';
import {
  encodeBase64,
  decodeBase64,
  encodeUTF8,
  decodeUTF8,
} from 'tweetnacl-util';

/**
 * Eroare dedicată pentru eșec de decriptare — distinctă de erori de rețea
 * sau de format, ca apelantul să poată decide explicit ce mesaj arată
 * utilizatorului (spre deosebire de a primi un string convențional care
 * poate fi confundat cu un mesaj real).
 */
export class DecryptionError extends Error {
  constructor(message = 'Decriptare eșuată: payload alterat sau chei incompatibile') {
    super(message);
    this.name = 'DecryptionError';
  }
}

/** Eroare pentru intrări invalide — separată de DecryptionError, fiindcă
 * aici problema e la apelant (parametru greșit), nu la conținutul criptat. */
export class CryptoInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CryptoInputError';
  }
}

const PUBLIC_KEY_LENGTH = nacl.box.publicKeyLength;   // 32 bytes
const SECRET_KEY_LENGTH = nacl.box.secretKeyLength;   // 32 bytes
const NONCE_LENGTH = nacl.box.nonceLength;            // 24 bytes

// ─── Validare internă ──────────────────────────────────────────
const assertBase64KeyLength = (value, expectedLength, fieldName) => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new CryptoInputError(`${fieldName} trebuie să fie un string non-gol (base64)`);
  }
  let decoded;
  try {
    decoded = decodeBase64(value);
  } catch {
    throw new CryptoInputError(`${fieldName} nu e base64 valid`);
  }
  if (decoded.length !== expectedLength) {
    throw new CryptoInputError(
      `${fieldName} are lungimea greșită după decodare: ${decoded.length} bytes (așteptat ${expectedLength})`
    );
  }
  return decoded;
};

// ─── Generare chei ──────────────────────────────────────────────
/**
 * Generează o pereche X25519 nouă. Cheile sunt întoarse ca base64
 * (portabile pentru stocare text în SecureStore și pentru transport JSON
 * către server), nu ca Uint8Array brut.
 *
 * Necesită `react-native-get-random-values` importat o singură dată, cât
 * mai devreme în App.js — altfel `nacl.box.keyPair()` folosește un RNG
 * nesigur sau aruncă, în funcție de mediu.
 */
export const generateKeyPair = () => {
  const pair = nacl.box.keyPair();
  return {
    privateKey: encodeBase64(pair.secretKey),
    publicKey: encodeBase64(pair.publicKey),
  };
};

// ─── Criptare / decriptare ──────────────────────────────────────
/**
 * Criptează `text` pentru `recipientPublicKey`, folosind cheia privată
 * proprie `myPrivateKey`. Returnează un singur string base64 auto-conținut
 * (nonce + ciphertext concatenate), gata de trimis ca `encrypted_payload`.
 *
 * Nonce generat fresh la fiecare apel (obligatoriu — refolosirea unui
 * nonce cu aceeași pereche de chei compromite complet confidențialitatea
 * XSalsa20). `nacl.randomBytes` folosește același RNG securizat ca
 * `keyPair()`.
 */
export const encryptMessage = (text, recipientPublicKey, myPrivateKey) => {
  if (typeof text !== 'string' || text.length === 0) {
    throw new CryptoInputError('text de criptat trebuie să fie un string non-gol');
  }
  const recipientPubKeyBytes = assertBase64KeyLength(
    recipientPublicKey, PUBLIC_KEY_LENGTH, 'recipientPublicKey'
  );
  const myPrivKeyBytes = assertBase64KeyLength(
    myPrivateKey, SECRET_KEY_LENGTH, 'myPrivateKey'
  );

  const nonce = nacl.randomBytes(NONCE_LENGTH);
  const messageBytes = decodeUTF8(text);

  const ciphertext = nacl.box(messageBytes, nonce, recipientPubKeyBytes, myPrivKeyBytes);

  // Concatenăm nonce + ciphertext într-un singur buffer, ca payload-ul
  // transportat să fie un singur token opac (fără separator ':' care ar
  // putea coincide accidental cu octeți din ciphertext-ul base64... deși
  // base64 nu conține ':', concatenarea la nivel de bytes elimină orice
  // ambiguitate de parsare).
  const combined = new Uint8Array(nonce.length + ciphertext.length);
  combined.set(nonce, 0);
  combined.set(ciphertext, nonce.length);

  return encodeBase64(combined);
};

/**
 * Decriptează un payload produs de `encryptMessage`. Aruncă
 * `DecryptionError` dacă payload-ul e malformat, cheile nu se potrivesc,
 * sau tag-ul de autentificare Poly1305 nu validează (payload alterat).
 *
 * Nu întoarce niciodată un string de tip "eroare" — apelantul TREBUIE să
 * prindă `DecryptionError` explicit (vezi ChatScreen.js).
 */
export const decryptMessage = (payload, senderPublicKey, myPrivateKey) => {
  if (typeof payload !== 'string' || payload.length === 0) {
    throw new CryptoInputError('payload de decriptat trebuie să fie un string non-gol');
  }
  const senderPubKeyBytes = assertBase64KeyLength(
    senderPublicKey, PUBLIC_KEY_LENGTH, 'senderPublicKey'
  );
  const myPrivKeyBytes = assertBase64KeyLength(
    myPrivateKey, SECRET_KEY_LENGTH, 'myPrivateKey'
  );

  let combined;
  try {
    combined = decodeBase64(payload);
  } catch {
    throw new DecryptionError('payload nu e base64 valid');
  }

  if (combined.length <= NONCE_LENGTH) {
    throw new DecryptionError('payload prea scurt pentru a conține nonce + ciphertext');
  }

  const nonce = combined.slice(0, NONCE_LENGTH);
  const ciphertext = combined.slice(NONCE_LENGTH);

  const decrypted = nacl.box.open(ciphertext, nonce, senderPubKeyBytes, myPrivKeyBytes);

  if (decrypted === null) {
    // nacl.box.open întoarce null (nu aruncă) la eșec de autentificare —
    // îl transformăm explicit în excepție, ca eșecul să nu poată fi
    // ignorat silențios de un `if` uitat la apelant.
    throw new DecryptionError();
  }

  return encodeUTF8(decrypted);
};