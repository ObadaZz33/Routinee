"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Bell, CalendarDays, CircleHelp, Download, Info, ListTodo, LockKeyhole, LogOut, Smartphone, Target, Trophy, Volume2 } from "lucide-react";
import { ZoneField } from "./editors";
import { Dialog } from "./primitives";
import { ProPlanPanel } from "./pro";
import { errorText, supabase } from "@/lib/supabase";
import type { Settings } from "@/lib/model";
import type { PushStatus } from "@/lib/pwa";
import { useLanguage } from "@/components/language";
import { LanguageSwitch } from "@/components/language-switch";
import { PhoneNotificationCheck } from "./phone-notification-check";
import { accountEmailFeedback, confirmationLinkFeedback, emailRedirect, useEmailCooldown, type EmailFeedback } from "./email-help";

export function Brand({ onInstall }: { onInstall: () => void }) {
  const { t } = useLanguage();
  return <div className="brand" dir="ltr">
    <Image src="/icons/icon-192.png" alt="" width={38} height={38} priority />
    <span>Routinee</span>
    <button className="icon-button brand-info" aria-label={t("How to install Routinee", "كيفية تثبيت Routinee")} onClick={onInstall}><Info size={19} /></button>
  </div>;
}

export function Auth({ inviteName, invitePending, onInstall }: {
  inviteName: string | null; invitePending: boolean; onInstall: () => void;
}) {
  const { t, translate } = useLanguage();
  const [signup, setSignup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<EmailFeedback | null>(null);
  const [note, setNote] = useState("");
  const [email, setEmail] = useState("");
  const [showVerification, setShowVerification] = useState(false);
  const emailInput = useRef<HTMLInputElement>(null);
  const cooldown = useEmailCooldown();

  useEffect(() => {
    const failure = confirmationLinkFeedback(window.location.href);
    if (failure) { setError(failure); setShowVerification(true); }
  }, []);

  function showError(err: unknown) {
    const feedback = accountEmailFeedback(err);
    setError(feedback);
    if (feedback.needsVerification) setShowVerification(true);
    if (feedback.cooldown) cooldown.start();
  }

  async function resendVerification() {
    if (!supabase || busy || cooldown.remaining || !emailInput.current?.reportValidity()) return;
    setBusy(true); setError(null); setNote(""); cooldown.start();
    try {
      const { error: failure } = await supabase.auth.resend({
        type: "signup", email: email.trim(), options: { emailRedirectTo: emailRedirect(window.location.href) },
      });
      if (failure) throw failure;
      setNote("verification");
    } catch (err) { showError(err); }
    finally { setBusy(false); }
  }

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || busy) return;
    const input = new FormData(event.currentTarget);
    const email = String(input.get("email")).trim();
    const password = String(input.get("password"));
    setBusy(true); setError(null); setNote("");
    try {
      if (signup) {
        const displayName = String(input.get("display_name") ?? "").trim();
        if (!displayName) throw new Error("Enter a display name.");
        const { data, error: failure } = await supabase.auth.signUp({
          email, password, options: { emailRedirectTo: emailRedirect(window.location.href), data: { display_name: displayName } },
        });
        if (failure) throw failure;
        if (!data.session) { setNote("verification"); setShowVerification(true); cooldown.start(); }
      } else {
        const { error: failure } = await supabase.auth.signInWithPassword({ email, password });
        if (failure) throw failure;
      }
    } catch (err) { showError(err); }
    finally { setBusy(false); }
  }

  async function enterAsGuest() {
    if (!supabase || busy) return;
    setBusy(true); setError(null); setNote("");
    try {
      const { error: failure } = await supabase.auth.signInAnonymously({ options: { data: { display_name: "Guest" } } });
      if (failure) throw failure;
    } catch (err) { showError(err); }
    finally { setBusy(false); }
  }

  return <div className="auth-screen">
    <header className="auth-header"><Brand onInstall={onInstall} /><LanguageSwitch /></header>
    <main className="auth-layout">
      <section className="auth-intro">
        <div className="auth-mark"><Image src="/icons/icon-192.png" alt="" width={72} height={72} priority /></div>
        <h1>{t("Make time", "خصّص وقتًا")}<br className="desktop-break" />{t(" for what matters.", " لما يهمّك.")}</h1>
        <p>{t("Plan your day, keep track of your goals, and make progress with friends.", "خطط ليومك، وتابع أهدافك، وتقدّم مع أصدقائك.")}</p>
        <ul className="auth-features">
          <li><ListTodo size={20} /><span><strong>{t("Daily tasks", "المهام اليومية")}</strong><small>{t("Set deadlines and repeat routines.", "حدّد المواعيد النهائية وكرّر روتينك.")}</small></span></li>
          <li><CalendarDays size={20} /><span><strong>{t("Calendar reminders", "تذكيرات التقويم")}</strong><small>{t("See what’s coming up and get a nudge.", "تابع مواعيدك القادمة وتلقّ تذكيرًا بها.")}</small></span></li>
          <li><Target size={20} /><span><strong>{t("Goals and private leaderboards", "الأهداف ولوحات المتصدرين الخاصة")}</strong><small>{t("See your progress and share points with friends.", "تابع تقدّمك وشارك نقاطك مع الأصدقاء.")}</small></span></li>
        </ul>
      </section>
      <section className="auth-card panel" aria-label={signup ? t("Create an account", "إنشاء حساب") : t("Sign in", "تسجيل الدخول")}>
        {inviteName && <div className="invite-preview"><Trophy size={22} /><p>{t("You’re invited to ", "لديك دعوة إلى ")}<strong>{inviteName}</strong></p></div>}
        {invitePending && !inviteName && <p className="field-hint">{t("Sign in to open your leaderboard invitation.", "سجّل الدخول لفتح دعوتك إلى لوحة المتصدرين.")}</p>}
        <h2>{signup ? t("Create your account", "أنشئ حسابك") : t("Welcome back", "مرحبًا بعودتك")}</h2>
        <p>{signup ? t("Start with an empty planner of your own.", "ابدأ بمخطط جديد خاص بك.") : t("Sign in to open your planner.", "سجّل الدخول لفتح مخططك.")}</p>
        {!supabase ? <div className="setup-note"><CircleHelp size={20} /><p>{t("Routinee needs a Supabase connection. Add your project URL and publishable key, then restart the app.", "يحتاج Routinee إلى اتصال بخدمة Supabase. أضف رابط المشروع والمفتاح القابل للنشر، ثم أعد تشغيل التطبيق.")}</p></div>
          : <form className="form" onSubmit={authenticate}>
            {signup && <label>{t("Display name", "اسم العرض")}<input name="display_name" autoComplete="nickname" maxLength={60} required /></label>}
            <label>{t("Email", "البريد الإلكتروني")}<input ref={emailInput} name="email" type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} required disabled={busy} /></label>
            <label>{t("Password", "كلمة المرور")}<input name="password" type="password" autoComplete={signup ? "new-password" : "current-password"} minLength={signup ? 8 : 1} required /></label>
            {error && <p className="form-error" role="alert">{error.en === "Enter a display name." ? t(error.en, "أدخل اسم عرض.") : error.en === error.ar ? translate(error.en) : t(error.en, error.ar)}</p>}
            {note && <p className="form-note" role="status">{t("Verification email requested. If your account needs confirmation, check your inbox and spam folder. Open the newest link, then sign in.", "طُلبت رسالة تحقق. إذا كان حسابك يحتاج إلى تأكيد، فتحقق من صندوق الوارد ومجلد الرسائل غير المرغوب فيها. افتح أحدث رابط، ثم سجّل الدخول.")}</p>}
            <button className="button primary auth-submit" disabled={busy || (signup && cooldown.remaining > 0)}>{busy ? t("Please wait…", "يرجى الانتظار…") : signup ? t("Create account", "إنشاء حساب") : t("Sign in", "تسجيل الدخول")} <ArrowRight size={18} /></button>
            {showVerification && <div>
              <p className="field-hint">{t("Check the email address above. Use the newest verification link. Email delivery can take a few minutes.", "تحقق من عنوان البريد أعلاه. استخدم أحدث رابط تحقق. قد يستغرق وصول البريد بضع دقائق.")}</p>
              <button type="button" className="button secondary" disabled={busy || cooldown.remaining > 0} onClick={resendVerification}>
                {t("Resend verification email", "إعادة إرسال رسالة التحقق")}{cooldown.remaining > 0 ? t(` (${cooldown.remaining}s)`, ` (${cooldown.remaining} ث)`) : ""}
              </button>
            </div>}
          </form>}
        {supabase && <button className="button quiet auth-switch" disabled={busy} onClick={() => { setSignup(!signup); setError(null); setNote(""); }}>
          {signup ? t("Back to sign in", "العودة إلى تسجيل الدخول") : t("Create account", "إنشاء حساب")}
        </button>}
        {supabase && !signup && <Link className="button quiet auth-switch" href="/forgot-password">{t("Forgot password?", "نسيت كلمة المرور؟")}</Link>}
        {supabase && !signup && !showVerification && <button className="button quiet auth-switch" disabled={busy} onClick={() => setShowVerification(true)}>{t("Need to verify your email?", "هل تحتاج إلى تأكيد بريدك؟")}</button>}
        {supabase && <div className="guest-entry">
          <button type="button" className="button secondary" disabled={busy} onClick={enterAsGuest}>{t("Continue as guest", "المتابعة كضيف")}</button>
          <p>{t("Try your personal planner without an account. AI coach, Weekly Review, and Pro require an account. Guest work cannot be recovered after signing out or clearing browser data.", "جرّب مخططك الشخصي دون حساب. يتطلب المدرّب الذكي والمراجعة الأسبوعية وPro حسابًا. لا يمكن استعادة عمل الضيف بعد تسجيل الخروج أو مسح بيانات المتصفح.")}</p>
        </div>}
      </section>
    </main>
  </div>;
}

type InstallPrompt = Event & {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export function useInstall() {
  const [install, setInstall] = useState<{ ios: boolean; embedded: boolean; standalone: boolean; prompt: InstallPrompt | null }>({
    ios: false, embedded: false, standalone: false, prompt: null,
  });
  useEffect(() => {
    const query = window.matchMedia("(display-mode: standalone)");
    function sync() {
      const agent = navigator.userAgent;
      const ios = /iPhone|iPad|iPod/i.test(agent) || (/Macintosh/i.test(agent) && navigator.maxTouchPoints > 1);
      const embedded = /FBAN|FBAV|Instagram|Line\/|TikTok|Snapchat|LinkedInApp|; wv\)/i.test(agent)
        || (ios && /AppleWebKit/.test(agent) && !/Safari|CriOS|FxiOS|EdgiOS/.test(agent));
      const standalone = query.matches || !!(navigator as Navigator & { standalone?: boolean }).standalone;
      setInstall((state) => ({ ...state, ios, embedded: embedded && !standalone, standalone }));
    }
    function ready(event: Event) {
      event.preventDefault();
      setInstall((state) => ({ ...state, prompt: event as InstallPrompt }));
    }
    function installed() { setInstall((state) => ({ ...state, prompt: null })); }
    sync();
    query.addEventListener("change", sync);
    window.addEventListener("beforeinstallprompt", ready);
    window.addEventListener("appinstalled", installed);
    return () => {
      query.removeEventListener("change", sync);
      window.removeEventListener("beforeinstallprompt", ready);
      window.removeEventListener("appinstalled", installed);
    };
  }, []);
  return { ...install, clearPrompt: () => setInstall((state) => ({ ...state, prompt: null })) };
}

export function InstallDialog({ install, onClose, openNotifications, signedIn }: {
  install: ReturnType<typeof useInstall>; onClose: () => void;
  openNotifications: () => void; signedIn: boolean;
}) {
  const { t } = useLanguage();
  const platforms = install.ios ? ["iPhone", "Android"] : ["Android", "iPhone"];
  const [pending, setPending] = useState(false);
  const [promptError, setPromptError] = useState("");
  async function prompt() {
    if (!install.prompt) return;
    setPending(true); setPromptError("");
    try {
      await install.prompt.prompt();
      await install.prompt.userChoice;
      install.clearPrompt();
    } catch {
      setPromptError("Use the steps below to install Routinee from your browser.");
      install.clearPrompt();
    } finally { setPending(false); }
  }
  return <Dialog title={t("Install Routinee", "تثبيت Routinee")} onClose={onClose}>
    <div className="install-body">
      {install.standalone
        ? <div className="setup-note"><Smartphone size={20} /><p>{t("You opened Routinee from your home screen.", "فتحت Routinee من الشاشة الرئيسية.")}</p></div>
        : <p>{t("Add Routinee to your home screen to launch it from its app icon.", "أضف Routinee إلى شاشتك الرئيسية لفتحه من أيقونة التطبيق.")}</p>}
      {!install.standalone && install.prompt && <button className="button primary" disabled={pending} onClick={prompt}><Download /> {t("Install Routinee", "تثبيت Routinee")}</button>}
      {promptError && <p className="form-error" role="alert">{t(promptError, "استخدم الخطوات أدناه لتثبيت Routinee من متصفحك.")}</p>}
      {install.embedded && <div className="setup-note"><Info size={20} /><p>{t(`Open this page in ${install.ios ? "Safari" : "Chrome"} from the app’s menu. You can also copy the link and paste it into the browser.`, `افتح هذه الصفحة في ${install.ios ? "Safari" : "Chrome"} من قائمة التطبيق. يمكنك أيضًا نسخ الرابط ولصقه في المتصفح.`)}</p></div>}
      {platforms.map((platform, index) => <details className="install-steps" key={platform} open={index === 0}>
        <summary>{platform === "iPhone" ? t("iPhone · Safari", "آيفون · Safari") : t("Android · Chrome", "أندرويد · Chrome")}</summary>
        {platform === "iPhone" ? <ol>
          <li>{t("Open Routinee in Safari and tap Share.", "افتح Routinee في Safari واضغط على مشاركة.")}</li>
          <li>{t("Choose ", "اختر ")}<strong>{t("Add to Home Screen", "إضافة إلى الشاشة الرئيسية")}</strong>.</li>
          <li>{t("Turn on ", "فعّل ")}<strong>{t("Open as Web App", "فتح كتطبيق ويب")}</strong>{t(" if shown, then tap ", " إن ظهر، ثم اضغط على ")}<strong>{t("Add", "إضافة")}</strong>.</li>
          <li>{t("Open Routinee from the new icon.", "افتح Routinee من الأيقونة الجديدة.")}</li>
        </ol> : <ol>
          <li>{t("Open Routinee in Chrome and tap the three-dot menu.", "افتح Routinee في Chrome واضغط على قائمة النقاط الثلاث.")}</li>
          <li>{t("Choose ", "اختر ")}<strong>{t("Add to home screen", "إضافة إلى الشاشة الرئيسية")}</strong>{t(" or ", " أو ")}<strong>{t("Install and create shortcut", "التثبيت وإنشاء اختصار")}</strong>{t(", then tap ", "، ثم اضغط على ")}<strong>{t("Install", "تثبيت")}</strong>{t(". Some versions show ", ". تعرض بعض الإصدارات خيار ")}<strong>{t("Install app", "تثبيت التطبيق")}</strong>{t(" directly.", " مباشرةً.")}</li>
          <li>{t("Follow the prompts and open Routinee from the new icon.", "اتبع التعليمات وافتح Routinee من الأيقونة الجديدة.")}</li>
        </ol>}
      </details>)}
      <div className="install-notifications">
        <h3><Bell size={19} /> {t("Reminders on iPhone", "التذكيرات على آيفون")}</h3>
        <p>{t("Web Push requires iOS 16.4 or later. After installing, open Routinee from its home-screen icon and tap ", "تتطلب إشعارات الويب نظام iOS 16.4 أو أحدث. بعد التثبيت، افتح Routinee من أيقونته على الشاشة الرئيسية واضغط على ")}<strong>{t("Enable Notifications", "تفعيل الإشعارات")}</strong>{t(" in Settings.", " في الإعدادات.")}</p>
        {install.standalone && (signedIn
          ? <button className="button secondary" onClick={openNotifications}>{t("Open notification settings", "فتح إعدادات الإشعارات")}</button>
          : <p>{t("Sign in to set up notifications.", "سجّل الدخول لإعداد الإشعارات.")}</p>)}
      </div>
    </div>
  </Dialog>;
}

export function SettingsPage({ settings, onSave, push, ios, standalone, pushBusy, guest, onEnable, onDisable, onTest, onSignOut, onInstall }: {
  settings: Settings; onSave: (data: Settings) => Promise<void>;
  push: PushStatus | null; ios: boolean; standalone: boolean; pushBusy: boolean; guest: boolean;
  onEnable: () => void; onDisable: () => void; onTest: () => Promise<boolean>; onSignOut: () => void; onInstall: () => void;
}) {
  const { t, translate } = useLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [quiet, setQuiet] = useState(settings.quiet_hours_enabled ?? false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true); setError("");
    try {
      const start = String(form.get("quiet_start") ?? settings.quiet_hours_start ?? "22:00");
      const end = String(form.get("quiet_end") ?? settings.quiet_hours_end ?? "07:00");
      if (start === end) throw new Error("Quiet hours must have different start and end times.");
      await onSave({ display_name: String(form.get("name")).trim(), timezone: String(form.get("timezone")), sound: form.has("sound"),
        quiet_hours_enabled: quiet, quiet_hours_start: start, quiet_hours_end: end });
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }

  return <>
    <div className="page-heading"><div><h1>{t("Settings", "الإعدادات")}</h1><p>{t("Manage your profile, time zone, and reminders.", "أدِر ملفك الشخصي والمنطقة الزمنية والتذكيرات.")}</p></div></div>
    <div className="settings-grid">
      <section className="panel settings-panel">
        <div className="panel-heading"><h2><LockKeyhole /> {t("Profile and preferences", "الملف الشخصي والتفضيلات")}</h2></div>
        <form className="form" onSubmit={save}>
          <label>{t("Display name", "اسم العرض")}<input name="name" defaultValue={settings.display_name} maxLength={60} required />
            <span className="field-hint">{t("Friends see this name on boards you join.", "يرى أصدقاؤك هذا الاسم في اللوحات التي تنضم إليها.")}</span>
          </label>
          <ZoneField value={settings.timezone} />
          <p className="field-hint">{t("Your chosen time zone displays your calendar. Existing repeating events keep their original time zone.", "يُعرض تقويمك حسب المنطقة الزمنية التي تختارها. تحتفظ الأحداث المتكررة الحالية بمنطقتها الزمنية الأصلية.")}</p>
          <label className="toggle-label"><input type="checkbox" name="sound" defaultChecked={settings.sound} /><Volume2 size={18} /> {t("Play a sound for in-app reminders", "تشغيل صوت للتذكيرات داخل التطبيق")}</label>
          <label className="toggle-label"><input type="checkbox" name="quiet" checked={quiet} onChange={event => setQuiet(event.target.checked)} />{t("Quiet hours", "ساعات الهدوء")}</label>
          <div className="quiet-hours-fields">
            <label>{t("Quiet hours start", "بداية ساعات الهدوء")}<input name="quiet_start" type="time" lang="en-GB" dir="ltr" defaultValue={settings.quiet_hours_start ?? "22:00"} required /></label>
            <label>{t("Quiet hours end", "نهاية ساعات الهدوء")}<input name="quiet_end" type="time" lang="en-GB" dir="ltr" defaultValue={settings.quiet_hours_end ?? "07:00"} required /></label>
          </div>
          <p className="field-hint">{t("During quiet hours, reminders wait until the end time in your saved time zone. You can snooze a reminder for 5, 15, or 60 minutes.", "خلال ساعات الهدوء، تنتظر التذكيرات حتى وقت النهاية حسب منطقتك الزمنية المحفوظة. يمكنك تأجيل التذكير 5 أو 15 أو 60 دقيقة.")}</p>
          {error && <p className="form-error" role="alert">{translate(error)}</p>}
          <div className="form-actions"><button className="button primary" disabled={busy}>{busy ? t("Saving…", "جارٍ الحفظ…") : t("Save settings", "حفظ الإعدادات")}</button></div>
        </form>
      </section>
      <section className="panel settings-panel">
        <div className="panel-heading"><h2><Bell /> {t("Notifications", "الإشعارات")}</h2></div>
        <div className="settings-body">
          <p>{t("Enable Web Push to receive reminders when Routinee is closed.", "فعّل إشعارات الويب لتلقي التذكيرات عندما يكون Routinee مغلقًا.")}</p>
          <dl className="status-list">
            <div><dt>{t("Browser permission", "إذن المتصفح")}</dt><dd>{push?.permission === "default" ? t("Ask on enable", "يُطلب عند التفعيل") : push?.permission === "granted" ? t("Allowed", "مسموح") : push?.permission === "denied" ? t("Blocked", "محظور") : push ? t("Unavailable", "غير متاح") : t("Checking…", "جارٍ التحقق…")}</dd></div>
            <div><dt>{t("This device", "هذا الجهاز")}</dt><dd>{push ? push.subscribed ? t("Subscribed", "مشترك") : t("Not subscribed", "غير مشترك") : t("Checking…", "جارٍ التحقق…")}</dd></div>
          </dl>
          {ios && !standalone && <p className="form-note">{t("On iPhone with iOS 16.4 or later, install Routinee and open it from your home screen before enabling notifications.", "على آيفون بنظام iOS 16.4 أو أحدث، ثبّت Routinee وافتحه من الشاشة الرئيسية قبل تفعيل الإشعارات.")}</p>}
          {push?.permission === "denied" && <p className="form-note">{t("Allow notifications in your browser or system settings, then reopen Routinee.", "اسمح بالإشعارات في إعدادات المتصفح أو النظام، ثم أعد فتح Routinee.")}</p>}
          {push && !push.configured && push.supported && <p className="form-note">{t("Web Push has not been configured on the server.", "لم يتم إعداد إشعارات الويب على الخادم.")}</p>}
          {push && !push.supported && !ios && <p className="form-note">{t("Web Push is unavailable in this browser or connection.", "إشعارات الويب غير متاحة في هذا المتصفح أو الاتصال.")}</p>}
          <div className="button-group">
            {push?.subscribed
              ? <button className="button secondary" disabled={pushBusy} onClick={onDisable}>{t("Disable notifications", "تعطيل الإشعارات")}</button>
              : <button className="button primary" disabled={pushBusy || !push?.supported || !push.configured || push.permission === "denied" || (ios && !standalone)} onClick={onEnable}>{t("Enable Notifications", "تفعيل الإشعارات")}</button>}
            <button className="button secondary" disabled={pushBusy || !push?.subscribed} onClick={onTest}>{t("Send Test Notification", "إرسال إشعار تجريبي")}</button>
          </div>
          <button className="button quiet" onClick={onInstall}><Smartphone size={17} /> {t("How to install Routinee", "كيفية تثبيت Routinee")}</button>
          <PhoneNotificationCheck enabled={Boolean(push?.subscribed)} busy={pushBusy} onTest={onTest} />
        </div>
      </section>
    </div>
    {guest ? <section className="panel settings-panel guest-settings"><h2>{t("Guest mode", "وضع الضيف")}</h2><p>{t("Your guest work cannot be recovered after you leave this session. Create an account to use AI coach, Weekly Review, and Pro.", "لا يمكن استعادة عمل الضيف بعد مغادرة هذه الجلسة. أنشئ حسابًا لاستخدام المدرّب الذكي والمراجعة الأسبوعية وPro.")}</p></section> : <ProPlanPanel />}
    <div className="sign-out-row"><button className="button secondary" disabled={pushBusy} onClick={onSignOut}><LogOut size={18} /> {guest ? t("Leave guest mode", "مغادرة وضع الضيف") : t("Sign out", "تسجيل الخروج")}</button></div>
  </>;
}
