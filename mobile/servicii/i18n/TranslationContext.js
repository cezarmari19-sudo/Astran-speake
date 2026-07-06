/**
 * mobile/servicii/i18n/TranslationContext.js
 *
 * Interfața React pentru i18n — singurul punct de contact între
 * componentele UI și motorul de traducere din `./index.js`.
 *
 * De ce Context și nu import direct al `i18n` în fiecare ecran: dacă
 * `setActiveLocale` ar muta doar starea internă a bibliotecii i18n-js,
 * componentele deja montate (ex. ChatsScreen randat înainte ca
 * utilizatorul să schimbe limba din Settings) nu ar re-randa automat —
 * React nu observă mutații pe module externe. Prin Context, schimbarea
 * de limbă devine o schimbare de stare React propriu-zisă, care
 * declanșează corect re-render pe orice component abonat via
 * `useTranslation()`.
 */
import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';
import { translate, setActiveLocale, getCurrentLocale, SUPPORTED_LOCALES } from './index';

const TranslationContext = createContext(null);

export function TranslationProvider({ initialLocale, children }) {
  const [locale, setLocaleState] = useState(initialLocale || getCurrentLocale());

  const changeLocale = useCallback(async (newLocale) => {
    await setActiveLocale(newLocale);
    setLocaleState(newLocale);
  }, []);

  // t() e recreat doar când `locale` se schimbă — orice componentă care
  // folosește t() ca dependență de useCallback/useMemo va re-evalua corect
  // la schimbarea limbii, dar nu la fiecare render nelegat de i18n.
  const t = useMemo(() => (key, options) => translate(key, options), [locale]);

  const value = useMemo(
    () => ({ locale, setLocale: changeLocale, t, supportedLocales: SUPPORTED_LOCALES }),
    [locale, changeLocale, t]
  );

  return (
    <TranslationContext.Provider value={value}>
      {children}
    </TranslationContext.Provider>
  );
}

/**
 * Hook de consum. Aruncă explicit dacă e folosit în afara Provider-ului —
 * fail-fast pe o greșeală de compunere a componentelor, în loc să
 * returneze silențios un `t` care nu funcționează.
 */
export const useTranslation = () => {
  const context = useContext(TranslationContext);
  if (context === null) {
    throw new Error('useTranslation trebuie folosit în interiorul unui <TranslationProvider>');
  }
  return context;
};