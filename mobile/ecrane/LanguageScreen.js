import React, { useEffect, useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import * as Localization from 'expo-localization';
import { setLocale, getSupportedLocales } from '../i18n';

/**
 * Etichete afișate DOAR în propria lor limbă (nu prin useTranslation),
 * fiindcă acest ecran există exact pentru momentul în care nicio limbă
 * nu a fost încă aleasă explicit — nu putem presupune o limbă activă
 * pentru a traduce interfața acestui ecran. Utilizatorul își recunoaște
 * limba vizual, independent de ce e presetat.
 */
const NATIVE_LABELS = Object.freeze({
  en: { name: 'English', title: 'Choose your language', continue: 'Continue' },
  ro: { name: 'Română', title: 'Alege limba', continue: 'Continuă' },
  de: { name: 'Deutsch', title: 'Sprache wählen', continue: 'Weiter' },
  ru: { name: 'Русский', title: 'Выберите язык', continue: 'Продолжить' },
});

export default function LanguageScreen({ navigation }) {
  const supportedLocales = getSupportedLocales();
  const [selected, setSelected] = useState(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    // Presetăm vizual limba detectată a device-ului, dar NU o aplicăm
    // automat — utilizatorul trebuie să apese explicit "Continuă": alegerea
    // finală rămâne a lui, nu o decizie tăcută a aplicației.
    const deviceLocales = Localization.getLocales();
    const deviceLanguageCode = deviceLocales?.[0]?.languageCode;
    setSelected(supportedLocales.includes(deviceLanguageCode) ? deviceLanguageCode : 'en');
  }, [supportedLocales]);

  const confirmSelection = useCallback(async () => {
    if (!selected || confirming) return;

    setConfirming(true);
    try {
      await setLocale(selected);
      navigation.replace('Welcome');
    } catch (e) {
      // setLocale aruncă doar pe UnsupportedLocaleError, imposibil aici
      // fiindcă `selected` vine mereu din supportedLocales — dar tratăm
      // defensiv oricum, ca un bug viitor (ex. modificare accidentală a
      // listei de limbi) să nu blocheze silențios ecranul.
      console.error('Eroare la salvarea limbii:', e);
      setConfirming(false);
    }
  }, [selected, confirming, navigation]);

  if (!selected) {
    // Interval scurt, cât timp citim Localization.getLocales() — sincron
    // în practică, dar tratat defensiv ca operație posibil asincronă pe
    // unele device-uri/versiuni de SO.
    return (
      <View style={styles.container}>
        <ActivityIndicator size="large" color="#075E54" />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{NATIVE_LABELS[selected].title}</Text>

      <View style={styles.optionsList}>
        {supportedLocales.map((code) => (
          <TouchableOpacity
            key={code}
            style={[styles.option, selected === code && styles.optionSelected]}
            onPress={() => setSelected(code)}
            disabled={confirming}
          >
            <Text style={[styles.optionText, selected === code && styles.optionTextSelected]}>
              {NATIVE_LABELS[code].name}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <TouchableOpacity
        style={[styles.continueButton, confirming && styles.continueButtonDisabled]}
        onPress={confirmSelection}
        disabled={confirming}
      >
        {confirming ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.continueButtonText}>{NATIVE_LABELS[selected].continue}</Text>
        )}
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#fff', padding: 24 },
  title: { fontSize: 24, fontWeight: 'bold', color: '#075E54', marginBottom: 32, textAlign: 'center' },
  optionsList: { width: '100%', marginBottom: 32 },
  option: {
    borderWidth: 1.5,
    borderColor: '#ddd',
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 20,
    marginBottom: 12,
  },
  optionSelected: { borderColor: '#075E54', backgroundColor: '#E8F5E9' },
  optionText: { fontSize: 17, color: '#333', textAlign: 'center' },
  optionTextSelected: { color: '#075E54', fontWeight: 'bold' },
  continueButton: {
    backgroundColor: '#075E54',
    paddingVertical: 16,
    borderRadius: 30,
    width: '100%',
    alignItems: 'center',
  },
  continueButtonDisabled: { opacity: 0.6 },
  continueButtonText: { color: '#fff', fontSize: 18, fontWeight: 'bold' },
});