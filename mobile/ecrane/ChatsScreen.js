import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  View, Text, FlatList, TouchableOpacity,
  StyleSheet, TextInput, Alert
} from 'react-native';
import { findUser, ApiValidationError, ApiRequestError } from '../servicii/api';
import { getContacts, saveContacts, getIdentity } from '../servicii/stocare';
import { useTranslation } from '../i18n';

const DISPLAY_ID_LENGTH = 7;
const USERNAME_MAX_LENGTH = 10;

/**
 * Validare pură, fără efecte secundare — regulile de format sunt
 * identice cu cele din api.js; mesajul de eroare, însă, e construit prin
 * `t` (funcția de traducere), ca validarea să rămână agnostică de limbă
 * dar mesajul afișat să respecte limba activă.
 */
const validateContactInput = (displayId, username, t) => {
  if (displayId.length !== DISPLAY_ID_LENGTH) {
    return t('chats.invalidIdLength', { length: DISPLAY_ID_LENGTH });
  }
  const trimmedUsername = username.trim();
  if (trimmedUsername.length < 1 || trimmedUsername.length > USERNAME_MAX_LENGTH) {
    return t('chats.invalidUsernameLength', { min: 1, max: USERNAME_MAX_LENGTH });
  }
  return null;
};

/**
 * Sub-component dedicat formularului de adăugare contact (SRP).
 * Izolează starea locală a inputurilor de starea listei de contacte din
 * părinte — tastarea în input nu declanșează re-render al FlatList-ului
 * cu toate contactele.
 */
function AddContactForm({ onAddContact, t }) {
  const [displayIdInput, setDisplayIdInput] = useState('');
  const [usernameInput, setUsernameInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = useCallback(async () => {
    if (submitting) return;

    const validationError = validateContactInput(displayIdInput, usernameInput, t);
    if (validationError) {
      Alert.alert(t('chats.invalidDataTitle'), validationError);
      return;
    }

    setSubmitting(true);
    try {
      await onAddContact(displayIdInput, usernameInput.trim());
      setDisplayIdInput('');
      setUsernameInput('');
    } finally {
      setSubmitting(false);
    }
  }, [displayIdInput, usernameInput, submitting, onAddContact, t]);

  return (
    <View style={styles.searchBar}>
      <TextInput
        style={[styles.input, styles.inputId]}
        placeholder={t('chats.addContactIdPlaceholder')}
        value={displayIdInput}
        onChangeText={setDisplayIdInput}
        maxLength={DISPLAY_ID_LENGTH}
        autoCapitalize="none"
        editable={!submitting}
      />
      <TextInput
        style={[styles.input, styles.inputUsername]}
        placeholder={t('chats.addContactUsernamePlaceholder')}
        value={usernameInput}
        onChangeText={setUsernameInput}
        maxLength={USERNAME_MAX_LENGTH}
        autoCapitalize="none"
        editable={!submitting}
      />
      <TouchableOpacity
        style={[styles.addBtn, submitting && styles.addBtnDisabled]}
        onPress={handleSubmit}
        disabled={submitting}
      >
        <Text style={styles.addBtnText}>+</Text>
      </TouchableOpacity>
    </View>
  );
}

export default function ChatsScreen({ navigation }) {
  const { t } = useTranslation();
  const [contacts, setContacts] = useState([]);
  const [myUsername, setMyUsername] = useState('');
  const [myDisplayId, setMyDisplayId] = useState('');

  useEffect(() => {
    let isMounted = true;

    const loadData = async () => {
      try {
        const [{ displayId, username }, saved] = await Promise.all([
          getIdentity(),
          getContacts(),
        ]);
        if (!isMounted) return;
        setMyUsername(username);
        setMyDisplayId(displayId);
        setContacts(saved);
      } catch (e) {
        // Eșec la citirea din storage local e un caz anormal (nu de
        // rețea) — semnalăm explicit, în loc să lăsăm ecranul gol fără
        // nicio explicație vizibilă utilizatorului.
        if (isMounted) {
          Alert.alert(t('chats.errorTitle'), t('chats.loadErrorBody'));
        }
      }
    };

    loadData();
    return () => { isMounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Buton de acces la Setări în header — dependențe explicite (navigation,
  // t) ca titlul/iconul să rămână corecte dacă limba se schimbă cât timp
  // utilizatorul e pe acest ecran (posibil: Settings -> schimbă limba ->
  // back -> ChatsScreen ar trebui să reflecte noua limbă imediat).
  useEffect(() => {
    navigation.setOptions({
      title: t('chats.title'),
      headerRight: () => (
        <View style={styles.headerActions}>
          <TouchableOpacity
            onPress={() => navigation.navigate('Groups')}
            style={styles.settingsBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Text style={styles.settingsBtnText}>👥</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => navigation.navigate('Settings')}
            style={styles.settingsBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Text style={styles.settingsBtnText}>⚙️</Text>
          </TouchableOpacity>
        </View>
      ),
    });
  }, [navigation, t]);

  const handleAddContact = useCallback(async (displayId, username) => {
    try {
      const user = await findUser(displayId, username);

      const alreadyExists = contacts.some(
        (c) => c.id === user.display_id || c.fullId === user.full_id
      );
      if (alreadyExists) {
        Alert.alert(t('chats.contactExistsTitle'), t('chats.contactExistsBody'));
        return;
      }

      const newContact = {
        id: user.display_id,
        fullId: user.full_id,
        username: user.username,
        publicKey: user.public_key,
      };
      const updated = [...contacts, newContact];
      await saveContacts(updated);
      setContacts(updated);
    } catch (e) {
      if (e instanceof ApiValidationError) {
        Alert.alert(t('chats.invalidDataTitle'), e.message);
      } else if (e instanceof ApiRequestError && e.status === 404) {
        Alert.alert(t('chats.notFoundTitle'), t('chats.notFoundBody'));
      } else {
        Alert.alert(t('chats.errorTitle'), e.message || t('chats.connectionErrorBody'));
      }
    }
  }, [contacts, t]);

  const keyExtractor = useCallback((item) => item.id, []);

  const renderContact = useCallback(({ item }) => (
    <TouchableOpacity
      style={styles.contact}
      onPress={() => navigation.navigate('Chat', { contact: item })}
    >
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>
          {(item.username || item.id)[0].toUpperCase()}
        </Text>
      </View>
      <View>
        <Text style={styles.contactName}>{item.username || item.id}</Text>
        <Text style={styles.contactId}>#{item.id}</Text>
      </View>
    </TouchableOpacity>
  ), [navigation]);

  const listEmptyComponent = useMemo(() => (
    <Text style={styles.empty}>{t('chats.emptyList')}</Text>
  ), [t]);

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.myName}>{myUsername}</Text>
        <Text style={styles.myId}>{t('chats.idLabel', { id: myDisplayId })}</Text>
      </View>

      <AddContactForm onAddContact={handleAddContact} t={t} />

      <FlatList
        data={contacts}
        keyExtractor={keyExtractor}
        renderItem={renderContact}
        ListEmptyComponent={listEmptyComponent}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  header: { backgroundColor: '#075E54', padding: 16 },
  myName: { color: '#fff', fontSize: 18, fontWeight: 'bold' },
  myId: { color: '#B2DFDB', fontSize: 12, marginTop: 2 },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  settingsBtn: { paddingHorizontal: 8, paddingVertical: 4 },
  settingsBtnText: { fontSize: 20 },
  searchBar: { flexDirection: 'row', padding: 10, borderBottomWidth: 1, borderColor: '#eee', gap: 6 },
  input: { flex: 1, borderWidth: 1, borderColor: '#ddd', borderRadius: 20, paddingHorizontal: 14, height: 40 },
  inputId: { flex: 0.9 },
  inputUsername: { flex: 1.1 },
  addBtn: { backgroundColor: '#075E54', borderRadius: 20, width: 40, height: 40, justifyContent: 'center', alignItems: 'center' },
  addBtnDisabled: { opacity: 0.5 },
  addBtnText: { color: '#fff', fontSize: 24, fontWeight: 'bold' },
  contact: { flexDirection: 'row', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderColor: '#f0f0f0' },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#075E54', justifyContent: 'center', alignItems: 'center', marginRight: 14 },
  avatarText: { color: '#fff', fontSize: 20, fontWeight: 'bold' },
  contactName: { fontSize: 16, fontWeight: '500' },
  contactId: { fontSize: 12, color: '#999', marginTop: 2 },
  empty: { textAlign: 'center', marginTop: 40, color: '#999', fontSize: 15 },
});