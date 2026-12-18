"use client";

import { useEffect, useSyncExternalStore } from "react";
import { Check, CloudOff, LoaderCircle, X } from "lucide-react";
import { saveFeedback } from "@/lib/save-feedback";
import { useLanguage } from "./language";

const idle = { state: "idle" } as const;

export function SaveIndicator({ userId }: { userId: string }) {
  const { t } = useLanguage();
  const value = useSyncExternalStore(saveFeedback.subscribe, saveFeedback.snapshot, () => idle);
  useEffect(() => { saveFeedback.reset(); return () => saveFeedback.reset(); }, [userId]);
  if (value.state === "idle") return null;
  const error = value.state === "error";
  const Icon = error ? CloudOff : value.state === "saving" ? LoaderCircle : Check;
  return <div className={`save-indicator save-${value.state}`} role="status" aria-live="polite" aria-atomic="true">
    <Icon size={15} aria-hidden="true" />
    <span>{error ? t("Couldn’t sync", "تعذّرت المزامنة") : value.state === "saving" ? t("Saving…", "جارٍ الحفظ…") : t("Saved", "تم الحفظ")}</span>
    {error && <button className="icon-button" onClick={() => saveFeedback.dismiss()} aria-label={t("Dismiss saving message", "إغلاق رسالة الحفظ")}><X size={15} /></button>}
    {error && <small>{t("Check your connection and the change before trying again.", "تحقّق من الاتصال ومن التغيير قبل المحاولة مجددًا.")}</small>}
  </div>;
}
