/**
 * mobile/servicii/idUtils.js
 *
 * Generare de identificatori criptografic siguri pentru `full_id`.
 *
 * Extras separat de WelcomeScreen.js (SRP): logica de generare a ID-ului
 * nu are legătură cu prezentarea UI și trebuie să poată fi testată izolat
 * și reutilizată (ex: viitor ecran de regenerare identitate).
 *
 * De ce nu Math.random(): Math.random() e un PRNG neconceput pentru
 * securitate — starea sa internă poate fi, în principiu, dedusă din
 * suficiente ieșiri observate, iar spațiul de semințe e mult mai mic decât
 * spațiul teoretic de 20 caractere alfanumerice. Un full_id e folosit ca
 * secret pe termen lung (echivalent unui token de autentificare), deci
 * trebuie generat cu un CSPRNG.
 */
import * as Crypto from 'expo-crypto';

export class IdGenerationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IdGenerationError';
  }
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ID_LENGTH = 20;

/**
 * Generează un full_id de ID_LENGTH caractere din ALPHABET, folosind
 * bytes criptografic siguri (expo-crypto -> getRandomBytes, backed de
 * SecRandomCopyBytes pe iOS / SecureRandom pe Android).
 *
 * Folosește rejection sampling în loc de `byte % alphabet.length`:
 * ALPHABET.length = 36, iar 256 % 36 = 4 ≠ 0, deci un simplu modulo ar
 * favoriza ușor primele 4 caractere ale alfabetului. Rejection sampling
 * elimină acest bias respingând byte-urile care ar introduce distorsiune,
 * cu un cost neglijabil (probabilitate de respingere ~14% per byte).
 */
export const generateSecureId = (length = ID_LENGTH) => {
  if (!Number.isInteger(length) || length <= 0) {
    throw new IdGenerationError('length trebuie să fie un întreg pozitiv');
  }

  const alphabetLength = ALPHABET.length;
  // Cel mai mare multiplu al alphabetLength care încape într-un byte (0-255).
  // Byte-urile peste acest prag sunt respinse pentru a elimina bias-ul modulo.
  const maxValidByte = Math.floor(256 / alphabetLength) * alphabetLength - 1;

  let result = '';
  // Buffer generat cu marjă (1.5x) pentru a reduce numărul de apeluri către
  // getRandomBytes în cazul tipic — optimizare minoră, fără impact asupra
  // corectitudinii (dacă marja nu ajunge, bucla while cere pur și simplu mai mult).
  const bufferMargin = Math.ceil(length * 1.5);

  while (result.length < length) {
    const bytes = Crypto.getRandomBytes(bufferMargin);
    for (let i = 0; i < bytes.length && result.length < length; i++) {
      if (bytes[i] <= maxValidByte) {
        result += ALPHABET[bytes[i] % alphabetLength];
      }
    }
  }

  return result;
};