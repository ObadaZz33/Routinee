import { useEffect, useState } from "react";

export type EmailFeedback = { en: string; ar: string; needsVerification?: boolean; cooldown?: boolean };

export function useEmailCooldown() {
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!retryAt) return;
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= retryAt) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAt]);
  return {
    remaining: Math.max(0, Math.ceil((retryAt - now) / 1000)),
    start() { const time = Date.now(); setNow(time); setRetryAt(time + 60_000); },
  };
}

export function emailRedirect(href: string, path: "/" | "/reset-password" = "/") {
  const current = new URL(href);
  const redirect = new URL(path, current.origin);
  const invite = current.searchParams.get("invite");
  if (invite && invite.length <= 256) redirect.searchParams.set("invite", invite);
  return redirect.href;
}

export function accountEmailFeedback(error: unknown): EmailFeedback {
  const failure = error && typeof error === "object" ? error as { code?: string; status?: number; message?: string } : {};
  const message = failure.message ?? "";
  if (failure.code === "email_not_confirmed" || /email not confirmed/i.test(message)) return {
    en: "Confirm your email before signing in. You can request another verification email below.",
    ar: "أكّد بريدك الإلكتروني قبل تسجيل الدخول. يمكنك طلب رسالة تحقق أخرى أدناه.", needsVerification: true,
  };
  if (failure.status === 429 || ["over_email_send_rate_limit", "over_request_rate_limit"].includes(failure.code ?? "") || /rate limit|too many requests|after \d+ seconds/i.test(message)) return {
    en: "Too many requests. Wait at least a minute before trying again.",
    ar: "هناك طلبات كثيرة. انتظر دقيقة على الأقل قبل المحاولة مجددًا.", cooldown: true,
  };
  if (failure.code === "email_address_not_authorized" || /sending.*email|smtp|email.*not authorized/i.test(message)) return {
    en: "Email delivery is temporarily unavailable. Try again later. If it continues, contact the Routinee owner.",
    ar: "إرسال البريد الإلكتروني غير متاح مؤقتًا. حاول لاحقًا. إذا استمرت المشكلة، تواصل مع مالك Routinee.",
  };
  if (failure.code === "invalid_credentials") return {
    en: "The email or password is incorrect. Try again or reset your password.",
    ar: "البريد الإلكتروني أو كلمة المرور غير صحيحة. حاول مجددًا أو أعد تعيين كلمة المرور.",
  };
  if (failure.code === "user_already_exists") return {
    en: "An account already uses this email. Sign in or reset your password.",
    ar: "يوجد حساب يستخدم هذا البريد بالفعل. سجّل الدخول أو أعد تعيين كلمة المرور.",
  };
  if (failure.code === "weak_password") return {
    en: "Choose a stronger password with at least eight characters.",
    ar: "اختر كلمة مرور أقوى تتكون من ثمانية أحرف على الأقل.",
  };
  return { en: message || "Try again in a moment.", ar: message || "حاول مجددًا بعد قليل." };
}

export function confirmationLinkFeedback(href: string): EmailFeedback | null {
  const url = new URL(href);
  const failed = [url.searchParams, new URLSearchParams(url.hash.slice(1))]
    .some(params => ["error", "error_code", "error_description"].some(name => params.has(name)));
  return failed ? {
    en: "This verification link has expired or was already used. Sign in if you already confirmed your email, or request a new verification email below.",
    ar: "انتهت صلاحية رابط التحقق أو استُخدم بالفعل. سجّل الدخول إذا كنت قد أكّدت بريدك، أو اطلب رسالة تحقق جديدة أدناه.", needsVerification: true,
  } : null;
}
