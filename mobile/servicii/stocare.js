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
export const saveMessages = async (contactId, messages) => {
  await AsyncStorage.setItem(`messages_${contactId}`, JSON.stringify(messages));
};

export const getMessages = async (contactId) => {
  const data = await AsyncStorage.getItem(`messages_${contactId}`);
  return data ? JSON.parse(data) : [];
};