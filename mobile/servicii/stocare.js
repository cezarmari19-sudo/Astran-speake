import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { deleteAccount } from './api';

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

// ─── Grupuri ──────────────────────────────────────────────────
/**
 * Grupurile se stochează separat de contacte (nu într-o listă unificată):
 * structural sunt diferite (un grup are o listă de membri cu chei publice
 * individuale, nu un singur `publicKey` ca un contact) — amestecarea lor
 * ar forța UI-ul să facă verificări de tip (`if (item.members)`) peste
 * tot unde acum iterează simplu peste contacte.
 *
 * Fiecare grup salvat local conține membrii SĂI (cu `fullId`+`publicKey`
 * per membru) — necesar pentru fan-out: la trimiterea unui mesaj de grup,
 * clientul criptează separat pentru fiecare membru, deci are nevoie de
 * cheia publică a fiecăruia disponibilă local, nu doar id-ul lui.
 */
export const saveGroups = async (groups) => {
  await AsyncStorage.setItem('groups', JSON.stringify(groups));
};

export const getGroups = async () => {
  const data = await AsyncStorage.getItem('groups');
  return data ? JSON.parse(data) : [];
};

// ─── Mesaje ───────────────────────────────────────────────────
const MESSAGES_KEY_PREFIX = 'messages_';
// Prefix distinct pentru mesajele de grup, ca să nu colizioneze cu cel de
// contacte 1-la-1 — un contact și un grup ar putea, teoretic, avea id-uri
// generate din același spațiu de caractere; prefixe diferite elimină orice
// ambiguitate de cheie fără a impune vreo constrângere suplimentară pe
// formatul id-urilor în sine.
const GROUP_MESSAGES_KEY_PREFIX = 'group_messages_';

export const saveMessages = async (contactId, messages) => {
  await AsyncStorage.setItem(`${MESSAGES_KEY_PREFIX}${contactId}`, JSON.stringify(messages));
};

export const getMessages = async (contactId) => {
  const data = await AsyncStorage.getItem(`${MESSAGES_KEY_PREFIX}${contactId}`);
  return data ? JSON.parse(data) : [];
};

export const saveGroupMessages = async (groupId, messages) => {
  await AsyncStorage.setItem(`${GROUP_MESSAGES_KEY_PREFIX}${groupId}`, JSON.stringify(messages));
};

export const getGroupMessages = async (groupId) => {
  const data = await AsyncStorage.getItem(`${GROUP_MESSAGES_KEY_PREFIX}${groupId}`);
  return data ? JSON.parse(data) : [];
};

// ─── Reset complet ──────────────────────────────────────────────
/**
 * Șterge identitatea, contactele, grupurile ȘI toate mesajele salvate
 * (per-contact și per-grup), readucând aplicația la starea exactă de
 * "prima instalare".
 *
 * Decizie de produs explicită: reset-ul e total, nu parțial. Păstrarea
 * contactelor/grupurilor după ștergerea identității ar lăsa date "orfane"
 * — legate de o identitate (full_id + private_key) care nu mai există,
 * ceea ce ar produce erori de criptare confuze dacă utilizatorul ar
 * încerca să trimită un mesaj din noua identitate către un contact/grup
 * salvat sub cea veche (cheia publică a NOII identități nu a fost
 * niciodată comunicată acelor destinatari).
 *
 * Extras separat de `clearIdentity` (SRP): `clearIdentity` rămâne
 * responsabil strict de identitate. Această funcție orchestrează toate
 * ștergerile necesare pentru reset-ul total cerut.
 *
 * Nu aruncă parțial: colectăm întâi toate cheile de mesaje existente
 * (getAllKeys + filtrare pe prefix, fiindcă AsyncStorage nu oferă un
 * index nativ al cheilor dinamice `messages_{id}`/`group_messages_{id}`),
 * apoi ștergem totul într-un singur apel `multiRemove` alături de
 * identitate, contacte și grupuri — minimizează numărul de operații I/O
 * și reduce fereastra în care starea ar putea rămâne parțial curățată
 * dacă procesul e întrerupt la mijloc.
 *
 * Ștergere pe server ÎNAINTE de ștergerea locală: dacă am șterge local
 * întâi, iar cererea către server ar eșua (rețea căzută, Render în
 * cold-start), am pierde fullId-ul definitiv — nu am mai avea NICIUN mod
 * de a mai cere ștergerea acelei identități de pe server vreodată. Cu
 * ordinea asta, dacă serverul nu răspunde, identitatea locală rămâne
 * intactă și userul poate încerca din nou.
 *
 * Returnează { serverDeleted: boolean } ca apelantul (SettingsScreen) să
 * poată alege ce arată userului dacă ștergerea pe server a eșuat — vezi
 * comentariul din SettingsScreen.js.
 */
export const resetAllData = async () => {
  const fullId = await SecureStore.getItemAsync('full_id').catch(() => null);

  let serverDeleted = true;
  if (fullId) {
    try {
      await deleteAccount(fullId);
    } catch (error) {
      // Eșec de rețea/server — nu blocăm reset-ul local (userul tot vrea
      // să-și șteargă datele de pe telefon acum), dar semnalăm mai departe
      // ca ecranul să poată avertiza că identitatea ar putea încă exista
      // pe server.
      serverDeleted = false;
    }
  }

  const allKeys = await AsyncStorage.getAllKeys();
  const messageKeys = allKeys.filter(
    (key) => key.startsWith(MESSAGES_KEY_PREFIX) || key.startsWith(GROUP_MESSAGES_KEY_PREFIX)
  );

  await Promise.all([
    SecureStore.deleteItemAsync('full_id').catch(() => {}),
    SecureStore.deleteItemAsync('private_key').catch(() => {}),
    AsyncStorage.multiRemove([
      'display_id',
      'username',
      'public_key',
      'contacts',
      'groups',
      ...messageKeys,
    ]),
  ]);

  return { serverDeleted };
};