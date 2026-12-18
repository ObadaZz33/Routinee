"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { ArrowRight, LockKeyhole, Mail } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Brand } from "./account";
import { useLanguage } from "@/components/language";
import { LanguageSwitch } from "@/components/language-switch";
import { accountEmailFeedback, useEmailCooldown, type EmailFeedback } from "./email-help";

export function PasswordRecovery({ mode, session, verified, onComplete, onInstall }: {
  mode: "request" | "reset"; session: Session | null | undefined; verified: boolean;
  onComplete: () => void; onInstall: () => void;
}) {
  const { t, translate } = useLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<EmailFeedback | null>(null);
  const [note, setNote] = useState("");
  const [done, setDone] = useState(false);
  const cooldown = useEmailCooldown();
  const requesting = mode === "request";
  const title = requesting ? t("Reset your password", "إعادة تعيين كلمة المرور") : done ? t("Password updated", "تم تحديث كلمة المرور") : t("Choose a new password", "اختر كلمة مرور جديدة");
  const validationMessage = (message: string) => {
    if (message === "Request a new reset link to continue.") return t(message, "اطلب رابط إعادة تعيين جديدًا للمتابعة.");
    if (message === "Use at least eight characters.") return t(message, "استخدم ثمانية أحرف على الأقل.");
    if (message === "Passwords do not match. Enter the same password in both fields.") return t(message, "كلمتا المرور غير متطابقتين. أدخل كلمة المرور نفسها في الحقلين.");
    return translate(message);
  };
  const redirectFailed = typeof window !== "undefined" && [
    new URLSearchParams(window.location.hash.slice(1)), new URLSearchParams(window.location.search),
  ].some(params => ["error", "error_code", "error_description"].some(name => params.has(name)));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || busy || (requesting && cooldown.remaining > 0)) return;
    const form = event.currentTarget;
    const input = new FormData(form);
    setBusy(true); setError(null); setNote("");
    try {
      if (requesting) {
        cooldown.start();
        const email = String(input.get("email") ?? "").trim();
        const redirectTo = new URL("/reset-password", window.location.origin).href;
        const { error: failure } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
        if (failure) throw failure;
        setNote("Password reset requested. If an account exists for this email, check your inbox and spam folder for a reset link. Delivery can take a few minutes; use the newest link.");
      } else {
        if (!session || !verified || redirectFailed) throw new Error("Request a new reset link to continue.");
        const password = String(input.get("password") ?? "");
        if (password.length < 8) throw new Error("Use at least eight characters.");
        if (password !== input.get("confirmation")) throw new Error("Passwords do not match. Enter the same password in both fields.");
        const { error: failure } = await supabase.auth.updateUser({ password });
        if (failure) throw failure;
        form.reset();
        setDone(true);
        onComplete();
      }
    } catch (err) {
      const feedback = accountEmailFeedback(err);
      setError(feedback);
      if (feedback.cooldown) cooldown.start();
    }
    finally { setBusy(false); }
  }

  return <div className="auth-screen">
    <header className="auth-header"><Brand onInstall={onInstall} /><LanguageSwitch /></header>
    <main className="auth-layout">
      <section className="auth-intro">
        <div className="auth-mark"><LockKeyhole size={40} aria-hidden="true" /></div>
        <h1>{t("Get back to", "عُد إلى")}<br className="desktop-break" />{t(" your routine.", " روتينك.")}</h1>
        <p>{t("Your planner is waiting. Use an email link to choose a new password for your existing account.", "مخططك بانتظارك. استخدم الرابط المرسل إلى بريدك الإلكتروني لاختيار كلمة مرور جديدة لحسابك الحالي.")}</p>
      </section>
      <section className="auth-card panel" aria-label={title}>
        <h2>{title}</h2>
        {!supabase ? <p className="form-error" role="alert">{t("Account recovery is temporarily unavailable. Please try again later.", "استعادة الحساب غير متاحة مؤقتًا. يرجى المحاولة لاحقًا.")}</p>
          : requesting ? <>
            <p>{t("Enter the email you used to create your Routinee account.", "أدخل البريد الإلكتروني الذي استخدمته لإنشاء حسابك في Routinee.")}</p>
            <form className="form" onSubmit={submit}>
              <label>{t("Email", "البريد الإلكتروني")}<input name="email" type="email" autoComplete="email" required disabled={busy} /></label>
              {error && <p className="form-error" role="alert">{error.en === error.ar ? validationMessage(error.en) : t(error.en, error.ar)}</p>}
              {note && <p className="form-note" role="status">{t(note, "طُلبت إعادة تعيين كلمة المرور. إذا كان هناك حساب مرتبط بهذا البريد، فتحقق من صندوق الوارد ومجلد الرسائل غير المرغوب فيها بحثًا عن رابط إعادة التعيين. قد يستغرق وصوله بضع دقائق؛ استخدم أحدث رابط.")}</p>}
              <button className="button primary auth-submit" disabled={busy || cooldown.remaining > 0}>{busy ? t("Sending…", "جارٍ الإرسال…") : t("Send reset link", "إرسال رابط إعادة التعيين")}{!busy && cooldown.remaining > 0 ? t(` (${cooldown.remaining}s)`, ` (${cooldown.remaining} ث)`) : ""}<Mail size={18} aria-hidden="true" /></button>
            </form>
          </> : session === undefined ? <p role="status">{t("Checking your reset link…", "جارٍ التحقق من رابط إعادة التعيين…")}</p>
            : done ? <>
              <p role="status">{t("Your new password is saved. You can use it the next time you sign in.", "تم حفظ كلمة المرور الجديدة. يمكنك استخدامها عند تسجيل الدخول في المرة القادمة.")}</p>
              <Link className="button primary auth-submit" href="/">{t("Open my planner", "فتح مخططي")}<ArrowRight size={18} aria-hidden="true" /></Link>
            </> : !session || !verified || redirectFailed ? <>
              <p className="form-error" role="alert">{t("This reset link is missing or has expired.", "رابط إعادة التعيين مفقود أو انتهت صلاحيته.")}</p>
              <p>{t("Request another email, then open the newest link.", "اطلب رسالة جديدة، ثم افتح أحدث رابط وصلك.")}</p>
              <Link className="button primary auth-submit" href="/forgot-password">{t("Request a new reset link", "طلب رابط إعادة تعيين جديد")}</Link>
            </> : <>
              <p>{t("Choose a password with at least eight characters.", "اختر كلمة مرور تتكون من ثمانية أحرف على الأقل.")}</p>
              <form className="form" onSubmit={submit}>
                <label>{t("New password", "كلمة المرور الجديدة")}<input name="password" type="password" autoComplete="new-password" minLength={8} required disabled={busy} /></label>
                <label>{t("Confirm new password", "تأكيد كلمة المرور الجديدة")}<input name="confirmation" type="password" autoComplete="new-password" minLength={8} required disabled={busy} /></label>
                {error && <p className="form-error" role="alert">{error.en === error.ar ? validationMessage(error.en) : t(error.en, error.ar)}</p>}
                <button className="button primary auth-submit" disabled={busy}>{busy ? t("Saving…", "جارٍ الحفظ…") : t("Update password", "تحديث كلمة المرور")}<ArrowRight size={18} aria-hidden="true" /></button>
              </form>
            </>}
        <Link className="button quiet auth-switch" href="/">{t("Back to sign in", "العودة إلى تسجيل الدخول")}</Link>
      </section>
    </main>
  </div>;
}
