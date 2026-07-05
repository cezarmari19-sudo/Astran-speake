import React, { useState, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet,
  Alert, ActivityIndicator, ScrollView
} from 'react-native';
import { resetAllData } from '../servicii/stocare';

/**
 * Ecran de setări minimal, cu o singură responsabilitate: reset complet
 * al identității locale (SRP — nu adăugăm alte setări aici până nu apare
 * o nevoie reală; a anticipa "poate mai adăugăm ceva" ar fi peste-inginerie
 * prematură pentru un ecran care momentan are un singur scop clar).
 */
export default function SettingsScreen({ navigation }) {
  const [resetting, setResetting] = useState(false);

  const performReset = useCallback(async () => {
    if (resetting) return; // gardă explicită împotriva dublului tap

    setResetting(true);
    try {
      await resetAllData();

      // navigation.reset (nu .replace!) golește complet stiva de
      // navigare: fără asta, ecranele Chats/Chat ar putea rămâne
      // dedesubt în istoric, iar un gest de "back" ar readuce
      // utilizatorul la o conversație legată de o identitate care nu
      // mai există — stare inconsistentă, potențial confuză sau chiar
      // eronată dacă acel ecran ar încerca să cripteze/decripteze cu
      // chei care tocmai au fost șterse.
      navigation.reset({
        index: 0,
        routes: [{ name: 'Welcome' }],
      });
    } catch (e) {
      console.error('Reset eșuat:', e);
      Alert.alert(
        'Eroare',
        'Ștergerea datelor a eșuat parțial. Repornește aplicația și încearcă din nou.'
      );
      setResetting(false);
    }
    // Nu resetăm `resetting` pe ramura de succes: navigarea schimbă
    // ecranul, componenta va fi demontată — resetarea stării ar fi
    // muncă irosită și, în cazuri rare de navigare rapidă, ar putea
    // declanșa un update pe o componentă deja demontată.
  }, [resetting, navigation]);

  const confirmReset = useCallback(() => {
    Alert.alert(
      'Șterge identitatea?',
      'Vei pierde definitiv: identitatea acestui telefon, toate contactele și toate mesajele. Nu există recuperare — nu există parolă sau cont pe server care să țină locul acestor date.',
      [
        { text: 'Anulează', style: 'cancel' },
        {
          text: 'Continuă',
          style: 'destructive',
          onPress: () => {
            // A doua confirmare, deliberat cu formulare diferită de prima
            // — previne un "tap dublu reflex" pe același buton să treacă
            // prin ambele dialoguri fără ca utilizatorul să citească
            // efectiv al doilea mesaj.
            Alert.alert(
              'Ești absolut sigur?',
              'Această acțiune este ireversibilă.',
              [
                { text: 'Anulează', style: 'cancel' },
                { text: 'Da, șterge tot', style: 'destructive', onPress: performReset },
              ]
            );
          },
        },
      ]
    );
  }, [performReset]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Cum funcționează identitatea ta</Text>
        <Text style={styles.paragraph}>
          Astran nu are conturi cu parolă. Identitatea ta (cele 20 de caractere secrete,
          plus cheia de criptare) există doar pe acest telefon.
        </Text>
        <Text style={styles.paragraph}>
          Codul de 7 caractere afișat pe ecranul principal este public — îl dai altcuiva
          doar ca să te adauge ca și contact sau să te alăture unui grup. Nu ține locul
          unei parole și nu permite nimănui să se conecteze la identitatea ta.
        </Text>
        <Text style={styles.paragraphWarning}>
          Dacă ștergi aplicația sau resetezi datele de mai jos, identitatea, contactele
          și mesajele se pierd definitiv. Nu există recuperare de pe alt telefon.
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Zonă periculoasă</Text>
        <TouchableOpacity
          style={[styles.dangerButton, resetting && styles.dangerButtonDisabled]}
          onPress={confirmReset}
          disabled={resetting}
        >
          {resetting ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.dangerButtonText}>Șterge identitatea și pornește din nou</Text>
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