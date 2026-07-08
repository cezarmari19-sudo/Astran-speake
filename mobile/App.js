// IMPORTANT: acest import TREBUIE să fie prima linie din fișier, înaintea
// oricărui alt import. Polyfill-ul instalează global `crypto.getRandomValues`,
// de care depinde `nacl.box.keyPair()` din servicii/crypto.js — dacă vreun alt
// modul (navigație, storage etc.) ar apuca să fie evaluat primul și ar atinge
// indirect `crypto` înainte ca polyfill-ul să existe, generarea de chei ar
// eșua sau ar folosi un RNG nesigur. Ordinea de mai jos nu e opțională.
import 'react-native-get-random-values';

import { useEffect, useState } from 'react';
import { Modal, View, Text, Pressable, Linking, StyleSheet, ActivityIndicator } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import AsyncStorage from '@react-native-async-storage/async-storage';
import LanguageScreen from './ecrane/LanguageScreen';
import WelcomeScreen from './ecrane/WelcomeScreen';
import ChatsScreen from './ecrane/ChatsScreen';
import ChatScreen from './ecrane/ChatScreen';
import GroupsScreen from './ecrane/GroupsScreen';
import GroupChatScreen from './ecrane/GroupChatScreen';
import SettingsScreen from './ecrane/SettingsScreen';
import { initializeLocale, hasConfirmedLocale, useTranslation } from './i18n';

const Stack = createNativeStackNavigator();
const DONATION_KEY = 'last_donation_prompt';
const INTERVAL_MS = 24 * 60 * 60 * 1000;

export default function App() {
  const [showDonation, setShowDonation] = useState(false);
  // null = încă se determină; altfel numele exact al rutei de pornire.
  // Separat explicit de un simplu "isBootstrapping" boolean, ca intenția
  // să fie clară: nu doar "se încarcă ceva", ci concret "care ecran e
  // cel corect de arătat primul".
  const [initialRouteName, setInitialRouteName] = useState(null);
  const { t } = useTranslation();

  useEffect(() => {
    // Bootstrap i18n ÎNAINTEA oricărei randări de conținut textual:
    // initializeLocale() setează limba activă (persistată sau detectată)
    // pe care useTranslation() din restul aplicației o va folosi imediat.
    // hasConfirmedLocale() decide dacă utilizatorul a trecut deja prin
    // LanguageScreen — dacă da, sărim direct la Welcome/Chats, altfel
    // arătăm LanguageScreen o singură dată, la prima instalare.
    const bootstrap = async () => {
      await initializeLocale();
      const confirmed = await hasConfirmedLocale();
      setInitialRouteName(confirmed ? 'Welcome' : 'Language');
    };
    bootstrap();
  }, []);

  useEffect(() => {
    const checkDonation = async () => {
      try {
        const last = await AsyncStorage.getItem(DONATION_KEY);
        if (!last || Date.now() - parseInt(last, 10) > INTERVAL_MS) {
          setShowDonation(true);
          await AsyncStorage.setItem(DONATION_KEY, Date.now().toString());
        }
      } catch {
        // Eșec silențios acceptabil aici: popup-ul de donație e strict
        // cosmetic, fără impact funcțional — nu merită să blocheze sau să
        // afecteze restul aplicației dacă AsyncStorage are o problemă
        // tranzitorie.
      }
    };
    checkDonation();
  }, []);

  if (initialRouteName === null) {
    // Fereastră scurtă (citire AsyncStorage) — ecran de încărcare minimal,
    // nu un flash de UI netradusă sau de rută greșită.
    return (
      <View style={styles.bootstrapContainer}>
        <ActivityIndicator size="large" color="#075E54" />
      </View>
    );
  }

  return (
    <NavigationContainer>
      <Stack.Navigator initialRouteName={initialRouteName}>
        <Stack.Screen name="Language" component={LanguageScreen} options={{ headerShown: false }} />
        <Stack.Screen name="Welcome" component={WelcomeScreen} options={{ headerShown: false }} />
        <Stack.Screen name="Chats" component={ChatsScreen} options={{ title: t('chats.title') }} />
        <Stack.Screen name="Chat" component={ChatScreen} />
        <Stack.Screen name="Groups" component={GroupsScreen} options={{ title: t('groups.title') }} />
        <Stack.Screen name="GroupChat" component={GroupChatScreen} />
        <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: t('settings.title') }} />
      </Stack.Navigator>

      <Modal visible={showDonation} transparent animationType="fade">
        <View style={styles.overlay}>
          <View style={styles.card}>
            <Text style={styles.title}>{t('donation.title')}</Text>
            <Text style={styles.body}>{t('donation.body')}</Text>
            <Pressable
              style={styles.btn}
              onPress={() => {
                Linking.openURL('https://buymeacoffee.com/AstranAi');
                setShowDonation(false);
              }}
            >
              <Text style={styles.btnText}>{t('donation.donateButton')}</Text>
            </Pressable>
            <Pressable onPress={() => setShowDonation(false)}>
              <Text style={styles.skip}>{t('donation.skipButton')}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  bootstrapContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#fff',
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  card: {
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 24,
    width: '100%',
    alignItems: 'center',
  },
  title: {
    fontSize: 20,
    fontWeight: 'bold',
    marginBottom: 12,
    textAlign: 'center',
  },
  body: {
    fontSize: 15,
    color: '#444',
    textAlign: 'center',
    marginBottom: 20,
    lineHeight: 22,
  },
  btn: {
    backgroundColor: '#FFDD00',
    paddingVertical: 12,
    paddingHorizontal: 32,
    borderRadius: 24,
    marginBottom: 12,
  },
  btnText: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#000',
  },
  skip: {
    fontSize: 14,
    color: '#888',
    marginTop: 4,
  },
});