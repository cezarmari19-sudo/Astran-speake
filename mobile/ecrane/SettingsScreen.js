import React, { useState, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet,
  Alert, ActivityIndicator, ScrollView
} from 'react-native';
import { resetAllData } from '../servicii/stocare';
import { useTranslation } from '../i18n';

/**
 * Etichete afișate mereu în propria lor limbă (nu prin t()) — la fel ca
 * pe LanguageScreen, un buton de limbă trebuie recunoscut vizual de
 * utilizator indiferent de limba curent activă a aplicației. Dacă un
 * utilizator vorbitor de germană ajunge accidental cu aplicația în rusă,
 * tot trebuie să poată recunoaște și apăsa "Deutsch".
 */
const NATIVE_LANGUAGE_NAMES = Object.freeze({
  en: 'English',
  ro: 'Română',
  de: 'Deutsch',
  ru: 'Русский',
});

/**
 * Ecran de setări cu două responsabilități clare (SRP la nivel de secțiune,
 * nu de fișier — ambele sunt suficient de mici încât separarea în fișiere
 * distincte ar fi peste-inginerie): schimbarea limbii și reset complet al
 * identității.
 */
export default function SettingsScreen({ navigation }) {
  const { t, locale, changeLocale, supportedLocales } = useTranslation();
  const [resetting, setResetting] = useState(false);
  const [changingLocale, setChangingLocale] = useState(false);

  const handleLanguageChange = useCallback(async (newLocale) => {
    if (changingLocale || newLocale === locale) return;
    setChangingLocale(true);
    try {
      await changeLocale(newLocale);
    } finally {
      setChangingLocale(false);
    }
  }, [changingLocale, locale, changeLocale]);

  const performReset = useCallback(async () => {
    if (resetting) return; // gardă explicită împotriva dublului tap

    setResetting(true);
    try {
      const { serverDeleted } = await resetAllData();

      // navigation.reset (nu .replace!) golește complet stiva de
      // navigare: fără asta, ecranele Chats/Chat ar putea rămâne
      // dedesubt în istoric, iar un gest de "back" ar readuce
      // utilizatorul la o conversație legată de o identitate care nu
      // mai există.
      navigation.reset({
        index: 0,
        routes: [{ name: 'Welcome' }],
      });

      // Datele locale sunt oricum șterse la acest punct (irevocabil) —
      // avertismentul e informativ, nu blocant, și apare DUPĂ navigare,
      // ca userul să vadă întâi că reset-ul local a reușit.
      if (!serverDeleted) {
        Alert.alert(t('settings.resetServerFailedTitle'), t('settings.resetServerFailedBody'));
      }
    } catch (e) {
      console.error('Reset eșuat:', e);
      Alert.alert(t('settings.resetErrorTitle'), t('settings.resetErrorBody'));
      setResetting(false);
    }
    // Nu resetăm `resetting` pe ramura de succes: navigarea schimbă
    // ecranul, componenta va fi demontată.
  }, [resetting, navigation, t]);

  const confirmReset = useCallback(() => {
    Alert.alert(
      t('settings.resetConfirmTitle'),
      t('settings.resetConfirmBody'),
      [
        { text: t('settings.resetConfirmCancel'), style: 'cancel' },
        {
          text: t('settings.resetConfirmContinue'),
          style: 'destructive',
          onPress: () => {
            // A doua confirmare, deliberat cu formulare diferită de prima
            // — previne un "tap dublu reflex" pe același buton să treacă
            // prin ambele dialoguri fără ca utilizatorul să citească
            // efectiv al doilea mesaj.
            Alert.alert(
              t('settings.resetFinalTitle'),
              t('settings.resetFinalBody'),
              [
                { text: t('settings.resetFinalCancel'), style: 'cancel' },
                { text: t('settings.resetFinalConfirm'), style: 'destructive', onPress: performReset },
              ]
            );
          },
        },
      ]
    );
  }, [performReset, t]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{t('settings.howItWorksTitle')}</Text>
        <Text style={styles.paragraph}>{t('settings.howItWorksParagraph1')}</Text>
        <Text style={styles.paragraph}>{t('settings.howItWorksParagraph2')}</Text>
        <Text style={styles.paragraphWarning}>{t('settings.howItWorksWarning')}</Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{t('settings.languageSectionTitle')}</Text>
        <View style={styles.languageList}>
          {supportedLocales.map((code) => (
            <TouchableOpacity
              key={code}
              style={[styles.languageOption, locale === code && styles.languageOptionSelected]}
              onPress={() => handleLanguageChange(code)}
              disabled={changingLocale}
            >
              <Text style={[styles.languageOptionText, locale === code && styles.languageOptionTextSelected]}>
                {NATIVE_LANGUAGE_NAMES[code]}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{t('settings.dangerZoneTitle')}</Text>
        <TouchableOpacity
          style={[styles.dangerButton, resetting && styles.dangerButtonDisabled]}
          onPress={confirmReset}
          disabled={resetting}
        >
          {resetting ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.dangerButtonText}>{t('settings.resetButton')}</Text>
          )}
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  content: { padding: 20 },
  section: { marginBottom: 32 },
  sectionTitle: { fontSize: 16, fontWeight: 'bold', color: '#075E54', marginBottom: 12 },
  paragraph: { fontSize: 14, color: '#444', lineHeight: 21, marginBottom: 12 },
  paragraphWarning: { fontSize: 14, color: '#B71C1C', lineHeight: 21, fontWeight: '500' },
  languageList: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  languageOption: {
    borderWidth: 1.5,
    borderColor: '#ddd',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  languageOptionSelected: { borderColor: '#075E54', backgroundColor: '#E8F5E9' },
  languageOptionText: { fontSize: 15, color: '#333' },
  languageOptionTextSelected: { color: '#075E54', fontWeight: 'bold' },
  dangerButton: {
    backgroundColor: '#B71C1C',
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 52,
  },
  dangerButtonDisabled: { opacity: 0.6 },
  dangerButtonText: { color: '#fff', fontSize: 15, fontWeight: 'bold', textAlign: 'center' },
});