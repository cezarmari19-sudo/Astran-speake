import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

// ─── Identitate ───────────────────────────────────────────────
// full_id și private_key sunt secretele reale ale identității: full_id
// funcționează practic ca o parolă (server-ul îl verifică la fiecare
// operație — vezi app/services/identity.py), iar private_key e cheia de
// criptare E2EE. AsyncStorage NU e criptat pe disc (fișier accesibil prin
// root, ADB backup sau extragere fizică) — de asta merg în SecureStore,
// care folosește Keychain (iOS) / Keystore (Android).
//
// display_id, username, public_key sunt publice prin design (exact ce dai
// altcuiva ca să te adauge la contacte) — nu au nevoie de SecureStore, care
// e mai lent și are limite de mărime; rămân în AsyncStorage.
export const saveIdentity = async (fullId, displayId, username, privateKey, publicKey) => {
  try {
    await SecureStore.setItemAsync('full_id', fullId);
    await SecureStore.setItemAsync('private_key', privateKey);
  } catch (error) {
    throw new Error(`Nu s-a putut salva identitatea în stocarea securizată: ${error.message}`);
  }

  try {
    await AsyncStorage.multiSet([
      ['display_id', displayId],
      ['username', username],
      ['public_key', publicKey],
    ]);
  } catch (error) {
    // Rollback: nu lăsăm full_id/private_key salvate fără restul
    // identității asociate — ar fi orfane și inutilizabile oricum.
    await SecureStore.deleteItemAsync('full_id').catch(() => {});
    await SecureStore.deleteItemAsync('private_key').catch(() => {});
    throw new Error(`Nu s-a putut salva identitatea în stocarea locală: ${error.message}`);
  }
};

export const getIdentity = async () => {
  const [fullId, privateKey] = await Promise.all([
    SecureStore.getItemAsync('full_id'),
    SecureStore.getItemAsync('private_key'),
  ]);
  const pairs = await AsyncStorage.multiGet(['display_id', 'username', 'public_key']);

  return {
    fullId,
    privateKey,
    displayId: pairs[0][1],
    username: pairs[1][1],
    publicKey: pairs[2][1],
  };
};

export const clearIdentity = async () => {
  // Nu există încă un flow de logout/ștergere cont în aplicație, dar acum
  // că full_id/private_key stau în SecureStore, e important să existe o
  // funcție explicită de curățare: pe iOS, datele din Keychain
  // supraviețuiesc dezinstalării aplicației dacă se reinstalează cu același
  // bundle ID — un "șters și reinstalat" NU garantează identitate nouă
  // decât dacă se cheamă explicit asta înainte.
  await Promise.all([
    SecureStore.deleteItemAsync('full_id').catch(() => {}),
    SecureStore.deleteItemAsync('private_key').catch(() => {}),
    AsyncStorage.multiRemove(['display_id', 'username', 'public_key']),
  ]);
};

// ─── Contacte ─────────────────────────────────────────────────
export const saveContacts = async (contacts) => {
  await AsyncStorage.setItem('contacts', JSON.stringify(contacts));
};

export const getContacts = async () => {
  const data = await AsyncStorage.getItem('contacts');
  return data ? JSON.parse(data) : [];
};

// ─── Mesaje ───────────────────────────────────────────────────
const MESSAGES_KEY_PREFIX = 'messages_';

export const saveMessages = async (contactId, messages) => {
  await AsyncStorage.setItem(`${MESSAGES_KEY_PREFIX}${contactId}`, JSON.stringify(messages));
};

export const getMessages = async (contactId) => {
  const data = await AsyncStorage.getItem(`${MESSAGES_KEY_PREFIX}${contactId}`);
  return data ? JSON.parse(data) : [];
};

// ─── Reset complet ──────────────────────────────────────────────
/**
 * Șterge identitatea, contactele ȘI toate mesajele salvate (per-contact),
 * readucând aplicația la starea exactă de "prima instalare".
 *
 * Decizie de produs explicită: reset-ul e total, nu parțial. Păstrarea
 * contactelor după ștergerea identității ar lăsa date "orfane" — contacte
 * legate de o identitate (full_id + private_key) care nu mai există, ceea
 * ce ar produce erori de criptare confuze dacă utilizatorul ar încerca să
 * trimită un mesaj din noua identitate către un contact salvat sub cea
 * veche (cheia publică a NOII identități nu a fost niciodată comunicată
 * acelui contact).
 *
 * Extras separat de `clearIdentity` (SRP): `clearIdentity` rămâne
 * responsabil strict de identitate și poate fi reutilizat izolat dacă
 * apare vreodată un flux diferit (ex. "regenerează identitatea, păstrează
 * contactele" — o decizie de produs distinctă, netratată aici). Această
 * funcție orchestrează toate ștergerile necesare pentru reset-ul total
 * cerut acum.
 *
 * Nu aruncă parțial: colectăm întâi toate cheile de mesaje existente
 * (getAllKeys + filtrare pe prefix, fiindcă AsyncStorage nu oferă un
 * index nativ al cheilor dinamice `messages_{contactId}`), apoi ștergem
 * totul într-un singur apel `multiRemove` alături de identitate și
 * contacte — minimizează numărul de operații I/O și reduce fereastra în
 * care starea ar putea rămâne parțial curățată dacă procesul e întrerupt
 * la mijloc (ex. aplicația e omorâtă de OS chiar în timpul reset-ului).
 */
export const resetAllData = async () => {
  const allKeys = await AsyncStorage.getAllKeys();
  const messageKeys = allKeys.filter((key) => key.startsWith(MESSAGES_KEY_PREFIX));

  await Promise.all([
    SecureStore.deleteItemAsync('full_id').catch(() => {}),
    SecureStore.deleteItemAsync('private_key').catch(() => {}),
    AsyncStorage.multiRemove([
      'display_id',
      'username',
      'public_key',
      'contacts',
      ...messageKeys,
    ]),
  ]);
};