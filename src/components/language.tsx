"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { isLanguage, languagePreferenceKey, type Language } from "@/lib/locale";
import { translateMessage } from "@/lib/messages";

type LanguageContextValue = {
  language: Language;
  locale: "en" | "ar-SY";
  dir: "ltr" | "rtl";
  setLanguage: (language: Language) => void;
  t: (english: string, arabic: string) => string;
  translate: (message: string) => string;
};

const LanguageContext = createContext<LanguageContextValue | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setCurrentLanguage] = useState<Language>("en");

  useEffect(() => {
    try {
      const saved = localStorage.getItem(languagePreferenceKey);
      if (isLanguage(saved)) setCurrentLanguage(saved);
    } catch { /* Preferences still work when storage is unavailable. */ }
    function synchronize(event: StorageEvent) {
      if (event.key === languagePreferenceKey) setCurrentLanguage(isLanguage(event.newValue) ? event.newValue : "en");
    }
    window.addEventListener("storage", synchronize);
    return () => window.removeEventListener("storage", synchronize);
  }, []);

  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  }, [language]);

  const setLanguage = useCallback((next: Language) => {
    if (!isLanguage(next)) return;
    setCurrentLanguage(next);
    try { localStorage.setItem(languagePreferenceKey, next); } catch { /* Keep the in-memory choice. */ }
  }, []);
  const t = useCallback((english: string, arabic: string) => language === "ar" ? arabic : english, [language]);
  const translate = useCallback((message: string) => translateMessage(message, language), [language]);
  const value = useMemo<LanguageContextValue>(() => ({ language, locale: language === "ar" ? "ar-SY" : "en", dir: language === "ar" ? "rtl" : "ltr", setLanguage, t, translate }), [language, setLanguage, t, translate]);

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const value = useContext(LanguageContext);
  if (!value) throw new Error("LanguageProvider is required.");
  return value;
}
