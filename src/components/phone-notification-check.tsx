"use client";

import { useState } from "react";
import { useLanguage } from "./language";

export function PhoneNotificationCheck({ enabled, busy, onTest }: { enabled: boolean; busy: boolean; onTest: () => Promise<boolean> }) {
  const { t } = useLanguage();
  const [result, setResult] = useState<"idle" | "sending" | "accepted" | "received" | "missing" | "failed">("idle");
  async function test() {
    setResult("sending");
    setResult(await onTest() ? "accepted" : "failed");
  }
  return <details className="phone-check">
    <summary>{t("Phone delivery check", "فحص وصول الإشعارات للهاتف")}</summary>
    <h3>{t("Check notifications on this phone", "تحقّق من الإشعارات على هذا الهاتف")}</h3>
    <ol>
      <li>{t("Open Routinee on the phone you want to receive reminders on. On iPhone, use the installed home-screen app.", "افتح Routinee على الهاتف الذي تريد تلقي التذكيرات عليه. على آيفون، استخدم التطبيق المثبّت على الشاشة الرئيسية.")}</li>
      <li>{t("Enable notifications above, then send a test below. The test bypasses quiet hours.", "فعّل الإشعارات من الأعلى، ثم أرسل اختبارًا من الأسفل. يصل الاختبار حتى خلال ساعات الهدوء.")}</li>
      <li>{t("Check the phone’s notification centre. Provider acceptance alone does not confirm delivery.", "تحقّق من مركز إشعارات الهاتف. قبول خدمة الإرسال وحده لا يؤكد وصول الإشعار.")}</li>
    </ol>
    <button className="button secondary" disabled={busy || !enabled || result === "sending"} onClick={() => { void test(); }}>{t("Send phone test", "إرسال اختبار للهاتف")}</button>
    {result === "accepted" && <><p className="form-note" role="status">{t("Test accepted. Did it appear in your phone’s notification centre?", "تم قبول الاختبار. هل ظهر في مركز إشعارات هاتفك؟")}</p><div className="button-group">
      <button className="button secondary" onClick={() => setResult("received")}>{t("I saw the notification", "وصلني الإشعار")}</button>
      <button className="button quiet" onClick={() => setResult("missing")}>{t("It didn’t arrive", "لم يصل")}</button>
    </div></>}
    {result === "received" && <p className="form-note" role="status">{t("You confirmed delivery on this device. To check background reminders, add a task with a reminder a few minutes ahead, then lock your phone.", "أكّدت وصول الإشعار على هذا الجهاز. لفحص التذكيرات في الخلفية، أضف مهمة بتذكير بعد بضع دقائق ثم اقفل هاتفك.")}</p>}
    {(result === "missing" || result === "failed") && <p className="form-note" role="status">{t("Check system notification permission, Focus / Do Not Disturb, and battery restrictions. Reopen Routinee, disable and enable notifications, then retry. On iPhone, open it from the home screen.", "تحقّق من إذن الإشعارات ووضع التركيز أو عدم الإزعاج وقيود البطارية. أعد فتح Routinee وعطّل الإشعارات ثم فعّلها وحاول مجددًا. على آيفون، افتحه من الشاشة الرئيسية.")}</p>}
  </details>;
}
