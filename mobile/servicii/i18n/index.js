/**
 * mobile/servicii/i18n/index.js
 *
 * Motorul de internaționalizare — singură sursă de adevăr pentru locale-ul
 * activ și pentru traducerea de chei în text.
 *
 * SRP: acest fișier răspunde DOAR de motorul i18n-js și de persistarea
 * alegerii de limbă. Nu conține JSX, nu știe nimic despre React — expunerea
 * către componente se face exclusiv prin hook-ul `useTranslation` din
 * `./TranslationContext.js`, ca implementarea concretă a bibliotecii de
 * i18n să poată fi înlocuită fără a atinge niciun ecran.
 */
import { I18n } from 'i18n-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Localization from 'expo-localization';

import ro from './locales/ro.json';
import en from './locales/en.json';
import de from './locales/de.json';
import ru from './locales/ru.json';

export const SUPPORTED_LOCALES = Object.freeze(['ro', 'en', 'de', 'ru']);
export const DEFAULT_LOCALE = 'en';
const LOCALE_STORAGE_KEY = 'app_locale';

const i18n = new I18n({ ro, en, de, ru });
i18n.enableFallback = true;
i18n.defaultLocale = DEFAULT_LOCALE;
i18n.locale = DEFAULT_LOCALE;
// Dezactivat intenționat: preferăm o cheie lipsă vizibilă ([[cheie]]) în
// loc de o "ghicire" silențioasă a bibliotecii, care ar putea ascunde o
// traducere incompletă în producție fără niciun semnal.
i18n.missingBehavior = 'error';

/**
 * Determină cea mai bună limbă implicită pentru ecranul de selecție
 * (folosită doar ca pre-selecție vizuală — utilizatorul tot alege explicit,
 * conform cerinței de produs). Nu persistă nimic, e o citire pură.
 */
export const guessDeviceLocale = () => {
  const deviceTag = Localization.getLocales()?.[0]?.languageCode;
  return SUPPORTED_LOCALES.includes(deviceTag) ? deviceTag : DEFAULT_LOCALE;
};

/**
 * Citește limba persistată. Returnează `null` explicit dacă nu există
 * nicio alegere salvată — apelantul (bootstrap-ul aplicației) decide ce
 * înseamnă asta (afișează ecranul de selecție), nu această funcție.
 */
export const loadPersistedLocale = async () => {
  try {
    const stored = await AsyncStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored && SUPPORTED_LOCALES.includes(stored)) {
      return stored;
    }
    return null;
  } catch (error) {
    // Eșec de citire din storage tratat ca "nicio limbă salvată", nu ca
    // eroare fatală — ecranul de selecție e un fallback sigur.
    console.error('Nu s-a putut citi limba salvată:', error);
    return null;
  }
};

/**
 * Aplică o limbă nouă motorului i18n ȘI o persistă. Aruncă explicit dacă
 * limba nu e suportată — previne silent-fail care ar lăsa aplicația
 * într-o stare de limbă parțial schimbată (motor pe o limbă, storage pe
 * alta) dacă apelantul trece din greșeală un cod de limbă invalid.
 */
export const setActiveLocale = async (localeCode) => {
  if (!SUPPORTED_LOCALES.includes(localeCode)) {
    throw new Error(`Limbă nesuportată: ${localeCode}`);
  }

  i18n.locale = localeCode;

  try {
    await AsyncStorage.setItem(LOCALE_STORAGE_KEY, localeCode);
  } catch (error) {
    // Motorul e deja pe limba corectă (UI-ul reacționează imediat) — doar
    // persistarea a eșuat. Nu revenim (rollback) la limba veche: ar
    // produce o experiență confuză (utilizatorul a văzut deja schimbarea).
    // Logăm ca eșecul să nu fie complet tăcut; la următoarea pornire a
    // aplicației, se va recurge la guessDeviceLocale ca fallback.
    console.error('Limba a fost aplicată, dar nu s-a putut salva:', error);
  }
};

export const translate = (key, options) => i18n.t(key, options);

export const getCurrentLocale = () => i18n.locale;

export default i18n;