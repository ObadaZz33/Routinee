"use client";

import { useState } from "react";
import { Check, Languages } from "lucide-react";
import { useLanguage } from "./language";
import { Dialog } from "./primitives";

export function LanguageSwitch({ compact = false }: { compact?: boolean }) {
  const { language, setLanguage, t } = useLanguage();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={compact ? "icon-button language-trigger" : "button secondary language-trigger"}
      aria-label={t("Language", "اللغة")} title={t("Language", "اللغة")} onClick={() => setOpen(true)}>
      <Languages size={20} aria-hidden="true" />{!compact && <span>{language === "ar" ? "العربية" : "English"}</span>}
    </button>
    {open && <Dialog title={t("Language", "اللغة")} onClose={() => setOpen(false)}>
      <div className="language-options" role="group" aria-label={t("Choose language", "اختر اللغة")}>
        <button type="button" lang="en" dir="ltr" aria-pressed={language === "en"} onClick={() => { setLanguage("en"); setOpen(false); }}>
          <span>English</span>{language === "en" && <Check size={20} aria-hidden="true" />}
        </button>
        <button type="button" lang="ar" dir="rtl" aria-pressed={language === "ar"} onClick={() => { setLanguage("ar"); setOpen(false); }}>
          <span>العربية</span>{language === "ar" && <Check size={20} aria-hidden="true" />}
        </button>
      </div>
      <p className="field-hint language-hint">{t("The app and new AI replies use this language. Your choice is remembered on this device.", "يستخدم التطبيق وردود الذكاء الاصطناعي الجديدة هذه اللغة. يُحفظ اختيارك على هذا الجهاز.")}</p>
    </Dialog>}
  </>;
}
