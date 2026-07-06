import React, { useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, FlatList } from 'react-native';
import { guessDeviceLocale } from '../servicii/i18n';
import { useTranslation } from '../servicii/i18n/TranslationContext';

const LANGUAGE_LABELS = Object.freeze({
  ro: { native: 'Română', flag: '🇷🇴' },
  en: { native: 'English', flag: '🇬🇧' },
  de: { native: 'Deutsch', flag: '🇩🇪' },
  ru: { native: 'Русский', flag: '🇷🇺' },
});

export default function LanguageScreen({ navigation }) {
  const { setLocale, supportedLocales } = useTranslation();
  const [selected, setSelected] = useState(() => guessDeviceLocale());

  const handleContinue = useCallback(async () => {
    await setLocale(selected);
    navigation.replace('Welcome');
  }, [selected, setLocale, navigation]);

  const renderItem = useCallback(({ item: code }) => {
    const label = LANGUAGE_LABELS[code];
    const isSelected = code === selected;
    return (
      <TouchableOpacity
        style={[styles.option, isSelected && styles.optionSelected]}
        onPress={() => setSelected(code)}
      >
        <Text style={styles.flag}>{label.flag}</Text>
        <Text style={[styles.optionText, isSelected && styles.optionTextSelected]}>
          {label.native}
        </Text>
        {isSelected && <Text style={styles.checkmark}>✓</Text>}
      </TouchableOpacity>
    );
  }, [selected]);

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Choose your language</Text>
      <Text style={styles.subtitle}>Alege limba · Sprache wählen · Выберите язык</Text>

      <FlatList
        data={supportedLocales}
        keyExtractor={(code) => code}
        renderItem={renderItem}
        style={styles.list}
      />

      <TouchableOpacity style={styles.continueBtn} onPress={handleContinue}>
        <Text style={styles.continueBtnText}>Continue</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff', padding: 24, justifyContent: 'center' },
  title: { fontSize: 26, fontWeight: 'bold', color: '#075E54', textAlign: 'center', marginBottom: 6 },
  subtitle: { fontSize: 13, color: '#888', textAlign: 'center', marginBottom: 32 },
  list: { flexGrow: 0, marginBottom: 24 },
  option: {
    flexDirection: 'row', alignItems: 'center',
    borderWidth: 1, borderColor: '#ddd', borderRadius: 12,
    padding: 16, marginVertical: 6,
  },
  optionSelected: { borderColor: '#075E54', backgroundColor: '#E8F5E9' },
  flag: { fontSize: 24, marginRight: 12 },
  optionText: { fontSize: 17, color: '#333', flex: 1 },
  optionTextSelected: { color: '#075E54', fontWeight: '600' },
  checkmark: { fontSize: 18, color: '#075E54', fontWeight: 'bold' },
  continueBtn: { backgroundColor: '#075E54', padding: 16, borderRadius: 30, alignItems: 'center' },
  continueBtnText: { color: '#fff', fontSize: 18, fontWeight: 'bold' },
});