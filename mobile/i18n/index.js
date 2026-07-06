/**
 * mobile/i18n/index.js
 *
 * Motor de internaționalizare minimal, dedicat.
 *
 * De ce nu i18next/react-i18next: acele biblioteci rezolvă probleme
 * (namespace-uri, pluralizare complexă, lazy-loading de traduceri per
 * ecran) pe care această aplicație nu le are — patru limbi, un set fix
 * și mic de chei, fără plural forms complexe (RU are reguli de plural
 * neregulate, dar nu folosim numere variabile în UI în acest stadiu).
 * A introduce o dependență grea pentru nevoi pe care nu le avem ar fi
 * exact peste-inginerie (încalcă KISS) — acest modul acoperă complet
 * cerința curentă și e simplu de extins dacă nevoile cresc.
 *
 * Responsabilități (SRP):
 * 1. Determină limba activă (persistată > device > fallback 'en')
 * 2. Caută + interpolează traduceri, cu fallback în lanț pe 'en'
 * 3. Persistă schimbarea de limbă și notifică observatorii înregistrați
 * 4. Distinge explicit "utilizatorul a confirmat o limbă" de "limba a
 *    fost doar auto-detectată" — necesar ca LanguageScreen să apară o
 *    singură dată, nu la fiecare pornire (vezi hasConfirmedLocale()).
 *
 * NU conține text tradus (vezi ro.json/en.json/de.json/ru.json) și NU
 * conține JSX (vezi hooks/componente consumatoare în ecrane).
 */
import * as Localization from 'expo-localization';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState, useCallback } from 'react';

import en from './en.json';
import ro from './ro.json';
import de from './de.json';
import ru from './ru.json';

const LOCALE_STORAGE_KEY = 'app_locale';
const LOCALE_CONFIRMED_KEY = 'app_locale_confirmed';
const FALLBACK_LOCALE = 'en';

const TRANSLATIONS = Object.freeze({ en, ro, de, ru });
const SUPPORTED_LOCALES = Object.freeze(Object.keys(TRANSLATIONS));

export class UnsupportedLocaleError extends Error {
  constructor(locale) {
    super(`Limba "${locale}" nu e suportată. Limbi disponibile: ${SUPPORTED_LOCALES.join(', ')}`);
    this.name = 'UnsupportedLocaleError';
  }
}

// ─── Stare internă a modulului ──────────────────────────────────
// Stare la nivel de modul (nu React state) intenționat: limba activă e o
// preocupare globală a aplicației, nu locală unei componente. Componentele
// se abonează prin hook-ul useTranslation, nu dețin ele însele starea.
let currentLocale = FALLBACK_LOCALE;
let isInitialized = false;
const listeners = new Set();

const notifyListeners = () => {
  for (const listener of listeners) listener(currentLocale);
};

/**
 * Determină limba inițială: persistată explicit de utilizator > limba
 * device-ului (dacă e una din cele suportate) > FALLBACK_LOCALE.
 *
 * Apelată o singură dată, la bootstrap-ul aplicației (vezi App.js) — nu
 * la fiecare acces la traduceri, ca să nu repetăm I/O asincron inutil.
 *
 * Notă importantă: această funcție NU marchează limba ca "aleasă
 * explicit" — doar oferă cea mai bună valoare presetată disponibilă.
 * Marcarea explicită se face doar prin setLocale() (apelat din
 * LanguageScreen la confirmarea utilizatorului).
 */
export const initializeLocale = async () => {
  if (isInitialized) return currentLocale;

  try {
    const persisted = await AsyncStorage.getItem(LOCALE_STORAGE_KEY);
    if (persisted && SUPPORTED_LOCALES.includes(persisted)) {
      currentLocale = persisted;
      isInitialized = true;
      return currentLocale;
    }
  } catch {
    // AsyncStorage indisponibil (caz anormal) — continuăm cu detectarea
    // din device, nu blocăm pornirea aplicației pentru atât.
  }

  const deviceLocales = Localization.getLocales();
  const deviceLanguageCode = deviceLocales?.[0]?.languageCode;
  currentLocale = SUPPORTED_LOCALES.includes(deviceLanguageCode)
    ? deviceLanguageCode
    : FALLBACK_LOCALE;

  isInitialized = true;
  return currentLocale;
};

/**
 * Verifică dacă utilizatorul a confirmat explicit o limbă (prin
 * LanguageScreen), distinct de simpla existență a unei valori curente
 * (care poate fi doar auto-detectată, niciodată confirmată).
 *
 * Fără această distincție separată, LanguageScreen ar reapărea la
 * fiecare pornire pentru orice utilizator a cărui limbă de device
 * coincide cu FALLBACK_LOCALE — un bug de logică ușor de ratat dacă
 * am fi verificat doar "există o valoare în AsyncStorage".
 */
export const hasConfirmedLocale = async () => {
  try {
    const confirmed = await AsyncStorage.getItem(LOCALE_CONFIRMED_KEY);
    return confirmed === 'true';
  } catch {
    return false;
  }
};

/**
 * Schimbă limba activă, persistă alegerea ca fiind explicit confirmată,
 * și notifică toate componentele abonate prin useTranslation(). Aruncă
 * explicit pe cod de limbă invalid — fail-fast, nu degradare silențioasă
 * la un cod necunoscut.
 */
export const setLocale = async (locale) => {
  if (!SUPPORTED_LOCALES.includes(locale)) {
    throw new UnsupportedLocaleError(locale);
  }
  currentLocale = locale;
  isInitialized = true;
  notifyListeners();

  try {
    await AsyncStorage.multiSet([
      [LOCALE_STORAGE_KEY, locale],
      [LOCALE_CONFIRMED_KEY, 'true'],
    ]);
  } catch (error) {
    // Persistarea a eșuat, dar schimbarea în-memorie a limbii a reușit
    // deja (utilizatorul vede efectul imediat) — logăm, nu aruncăm mai
    // departe: eșecul de persistare nu trebuie să blocheze interacțiunea
    // curentă, doar înseamnă că alegerea nu va supraviețui unui restart.
    console.error('Nu s-a putut persista limba aleasă:', error);
  }
};

export const getCurrentLocale = () => currentLocale;
export const getSupportedLocales = () => SUPPORTED_LOCALES;

/**
 * Caută o cheie punctată (ex: "chats.addContact") în obiectul de
 * traduceri al unei limbi. Extras separat (DRY): folosit atât de
 * translate() cât și, potențial, de teste unitare izolate.
 */
const lookupKey = (translationTree, dottedKey) => {
  return dottedKey
    .split('.')
    .reduce((node, segment) => (node && typeof node === 'object' ? node[segment] : undefined), translationTree);
};

/**
 * Interpolare simplă {{variabilă}} → valoare. Deliberat NU suportă
 * expresii sau logică în șabloane (ex. condiționale) — acoperă nevoia
 * reală (introducerea unui username sau cod într-un text tradus) fără
 * a deveni un mini-limbaj de șabloane, care ar fi complexitate
 * nejustificată pentru cazul de față.
 */
const interpolate = (template, params) => {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match
  );
};

/**
 * Traduce o cheie pentru limba activă curentă, cu fallback pe engleză
 * dacă lipsește, și pe cheia brută dacă lipsește și din engleză (semnal
 * vizibil de "traducere lipsă" în dezvoltare, mai util decât un ecran gol).
 */
export const translate = (dottedKey, params) => {
  const activeTree = TRANSLATIONS[currentLocale];
  const fallbackTree = TRANSLATIONS[FALLBACK_LOCALE];

  const value = lookupKey(activeTree, dottedKey) ?? lookupKey(fallbackTree, dottedKey);

  if (value === undefined) {
    console.warn(`Traducere lipsă pentru cheia: "${dottedKey}"`);
    return dottedKey;
  }

  return interpolate(value, params);
};

/**
 * Hook React pentru consum în componente. Se abonează la schimbări de
 * limbă (re-render automat la setLocale()) și se dezabonează corect la
 * demontare — previne memory leak de listeneri acumulați dacă
 * utilizatorul navighează des între ecrane.
 *
 * Returnează { t, locale, changeLocale } — set minimal, suficient pentru
 * orice ecran care are nevoie fie doar de traducere (t), fie și de
 * control asupra limbii (changeLocale, folosit doar în SettingsScreen).
 */
export const useTranslation = () => {
  const [locale, setLocaleState] = useState(currentLocale);

  useEffect(() => {
    const listener = (newLocale) => setLocaleState(newLocale);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, []);

  const t = useCallback((dottedKey, params) => translate(dottedKey, params), [locale]);

  const changeLocale = useCallback(async (newLocale) => {
    await setLocale(newLocale);
  }, []);

  return { t, locale, changeLocale, supportedLocales: SUPPORTED_LOCALES };
};