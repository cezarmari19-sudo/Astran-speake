import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet,
  ActivityIndicator, TextInput, Alert
} from 'react-native';
import { registerUser } from '../servicii/api';
import { saveIdentity, getIdentity } from '../servicii/stocare';
import { generateKeyPair } from '../servicii/crypto';
import { generateSecureId } from '../servicii/idUtils';
import { useTranslation } from '../i18n';

const USERNAME_MIN_LENGTH = 1;
const USERNAME_MAX_LENGTH = 10;

/**
 * Validare pură, fără efecte secundare — separată de handler-ul de UI ca
 * să poată fi testată independent și reutilizată. Mesajul de eroare e
 * construit prin funcția de traducere `t` primită ca parametru, nu
 * hardcodat — validarea rămâne agnostică de limbă, dar mesajul afișat
 * respectă limba activă a utilizatorului.
 */
const validateUsername = (rawUsername, t) => {
  const trimmed = rawUsername.trim();
  if (trimmed.length < USERNAME_MIN_LENGTH || trimmed.length > USERNAME_MAX_LENGTH) {
    return {
      valid: false,
      trimmed,
      error: t('welcome.invalidUsernameLength', { min: USERNAME_MIN_LENGTH, max: USERNAME_MAX_LENGTH }),
    };
  }
  return { valid: true, trimmed, error: null };
};

export default function WelcomeScreen({ navigation }) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [username, setUsername] = useState('');

  useEffect(() => {
    let isMounted = true;

    const checkIdentity = async () => {
      try {
        const { fullId } = await getIdentity();
        if (!isMounted) return;
        if (fullId) {
          navigation.replace('Chats');
        } else {
          setLoading(false);
        }
      } catch {
        // Identitate absentă sau ilizibilă => tratăm ca "utilizator nou",
        // nu ca eroare fatală: ecranul de creare cont e fallback-ul corect.
        if (isMounted) setLoading(false);
      }
    };

    checkIdentity();
    // Cleanup previne un `setState` pe componentă demontată dacă
    // navigarea se întâmplă în timp ce checkIdentity e încă în zbor
    // (posibil pe conexiuni foarte lente la storage).
    return () => { isMounted = false; };
  }, [navigation]);

  const createAccount = useCallback(async () => {
    // Gardă explicită împotriva dublului tap, independentă de disable-ul
    // vizual al butonului (care ar putea întârzia un frame pe device-uri
    // lente).
    if (creating) return;

    const { valid, trimmed, error } = validateUsername(username, t);
    if (!valid) {
      Alert.alert(t('welcome.invalidUsernameTitle'), error);
      return;
    }

    setCreating(true);
    setLoading(true);

    let fullId;
    let keyPair;
    try {
      fullId = generateSecureId();
      keyPair = generateKeyPair();
    } catch (e) {
      // Eșec la generare locală (fără rețea implicată) — mesaj distinct,
      // ca utilizatorul să nu creadă că e o problemă de conexiune.
      Alert.alert(t('welcome.internalErrorTitle'), t('welcome.internalErrorBody'));
      setLoading(false);
      setCreating(false);
      return;
    }

    try {
      const result = await registerUser(fullId, keyPair.publicKey, trimmed);
      if (!result?.display_id) {
        throw new Error(t('welcome.invalidServerResponse'));
      }
      await saveIdentity(fullId, result.display_id, trimmed, keyPair.privateKey, keyPair.publicKey);
      navigation.replace('Chats');
      // Nu mai resetăm `loading`/`creating` aici intenționat: navigarea
      // schimbă ecranul, iar componenta va fi demontată — resetarea ar fi
      // muncă irosită și, în cazuri rare de fast-navigation, ar putea
      // declanșa un update pe o componentă deja demontată.
    } catch (e) {
      Alert.alert(t('welcome.errorTitle'), e.message || t('welcome.connectionErrorBody'));
      setLoading(false);
      setCreating(false);
    }
  }, [username, creating, navigation, t]);

  if (loading) return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color="#075E54" />
    </View>
  );

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{t('welcome.title')}</Text>
      <Text style={styles.subtitle}>{t('welcome.subtitle')}</Text>
      <TextInput
        style={styles.input}
        placeholder={t('welcome.usernamePlaceholder')}
        value={username}
        onChangeText={setUsername}
        maxLength={USERNAME_MAX_LENGTH}
        autoCapitalize="none"
        editable={!creating}
      />
      <TouchableOpacity
        style={[styles.button, creating && styles.buttonDisabled]}
        onPress={createAccount}
        disabled={creating}
      >
        <Text style={styles.buttonText}>{t('welcome.createAccount')}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#fff', padding: 24 },
  title: { fontSize: 42, fontWeight: 'bold', color: '#075E54', marginBottom: 10 },
  subtitle: { fontSize: 16, color: '#666', marginBottom: 40 },
  input: { width: '100%', borderWidth: 1, borderColor: '#ddd', borderRadius: 12, padding: 14, fontSize: 16, marginBottom: 16 },
  button: { backgroundColor: '#075E54', padding: 16, borderRadius: 30, width: '100%', alignItems: 'center' },
  buttonDisabled: { opacity: 0.6 },
  buttonText: { color: '#fff', fontSize: 18, fontWeight: 'bold' },
});