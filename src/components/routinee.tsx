"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Bell, CalendarDays, Check, Crown, House, ListChecks, Settings as SettingsIcon, Sparkles, Target, Timer, Trophy, X } from "lucide-react";
import { addDays, dateKey, deviceZone, emptyWorkspace, startOfWeek, type Alert, type Goal, type Item, type Kind, type Scope, type Settings, type Workspace } from "@/lib/model";
import { disablePush, enablePush, pushStatus, registerServiceWorker, sendTestPush, type PushStatus } from "@/lib/pwa";
import { errorText, rpc, supabase } from "@/lib/supabase";
import { loadProStatus } from "@/lib/pro";
import { hasRecoveryContext, rememberRecovery } from "@/lib/recovery-context";
import { Auth, Brand, InstallDialog, SettingsPage, useInstall } from "./account";
import { GoalEditor, ItemEditor } from "./editors";
import { Calendar, Goals, Home, Retry, type CalendarView } from "./planner";
import { Leaderboards } from "./leaderboards";
import { WeeklyReview } from "./planning";
import { PasswordRecovery } from "./password-recovery";
import { ProManagementPage } from "./pro";
import { CoachPage } from "./coach";
import { FocusPage } from "./focus";
import { Dialog } from "./primitives";
import { useLanguage } from "./language";
import { LanguageSwitch } from "./language-switch";
import { SaveIndicator } from "./save-indicator";
import { RoutineTemplatesPage } from "./routine-templates";
import type { RoutineDayDraft } from "@/lib/routines";
import { HabitsPage } from "./habits";
import { SectionReset, type ResetSection } from "./section-reset";

const sections = [
  { label: "Home", arabic: "الرئيسية", path: "/", icon: House },
  { label: "Goals", arabic: "الأهداف", path: "/goals", icon: Target },
  { label: "Calendar", arabic: "التقويم", path: "/calendar", icon: CalendarDays },
  { label: "Leaderboards", arabic: "لوحات الترتيب", path: "/leaderboards", icon: Trophy },
  { label: "AI coach", arabic: "المدرّب الذكي", path: "/ai", icon: Sparkles },
];
const initialSettings = { display_name: "Member", timezone: "UTC", sound: false };
const resetSections: Readonly<Record<string, ResetSection | undefined>> = {
  "/": "tasks", "/calendar": "calendar", "/goals": "goals", "/routines": "routines",
  "/habits": "habits", "/focus": "focus", "/ai": "chats", "/review": "review",
};

function GuestLocked({ feature, arabic, onLeave }: { feature: string; arabic: string; onLeave: () => void }) {
  const { t } = useLanguage();
  return <section className="panel guest-locked">
    <h1>{t(`Create an account to use ${feature}`, `أنشئ حسابًا لاستخدام ${arabic}`)}</h1>
    <p>{t("You can keep trying tasks, goals, calendar, habits, routines, and focus in guest mode.", "يمكنك متابعة تجربة المهام والأهداف والتقويم والعادات والروتين والتركيز في وضع الضيف.")}</p>
    <button className="button primary" onClick={onLeave}>{t("Create account or sign in", "إنشاء حساب أو تسجيل الدخول")}</button>
  </section>;
}
type Editor = { type: "item"; kind: Kind; date: string; item?: Item } | { type: "goal"; goal?: Goal };
type Notice = { message: string; error: boolean };

export function Routinee() {
  const { t, translate } = useLanguage();
  const path = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<Session | null | undefined>(supabase ? undefined : null);
  const [recoveryVerified, setRecoveryVerified] = useState(false);
  const [showInstall, setShowInstall] = useState(false);
  const [invite, setInvite] = useState("");
  const [inviteName, setInviteName] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [selectedBoard, setSelectedBoard] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const install = useInstall();

  useEffect(() => {
    void registerServiceWorker().catch(() => {});
    if (!supabase) return;
    const { data } = supabase.auth.onAuthStateChange((event, value) => {
      const recovering = event === "PASSWORD_RECOVERY" && !!value;
      if (recovering || !value) rememberRecovery(value);
      setRecoveryVerified(recovering || hasRecoveryContext(value));
      setSession(value);
      if (recovering) router.replace("/reset-password");
    });
    return () => data.subscription.unsubscribe();
  }, [router]);

  useEffect(() => {
    function readInvite() {
      const token = new URL(window.location.href).searchParams.get("invite");
      setInvite(token && token.length <= 256 ? token : "");
    }
    readInvite();
    window.addEventListener("popstate", readInvite);
    return () => window.removeEventListener("popstate", readInvite);
  }, [path]);

  useEffect(() => {
    if (!invite || !supabase) return;
    let stale = false;
    setInviteName(null); setInviteError("");
    rpc<{ name: string } | null>("invite_preview", { p_token: invite }).then(
      (result) => { if (!stale) { setInviteName(result?.name ?? null); setInviteError(result ? "" : "This invite link has expired or was revoked."); } },
      () => { if (!stale) setInviteError("The invitation could not be opened. Try the link again."); },
    );
    return () => { stale = true; };
  }, [invite]);

  const notify = useCallback((message: string, error = false) => setNotice({ message, error }), []);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), notice.error ? 8500 : 4200);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  function clearInvite() {
    const url = new URL(window.location.href);
    url.searchParams.delete("invite");
    history.replaceState(history.state, "", url);
    setInvite(""); setInviteName(null); setInviteError("");
  }

  const inviteUI = session && invite ? { name: inviteName, error: inviteError, busy: inviteBusy } : null;
  const join = async () => {
    setInviteBusy(true);
    try {
      const board = await rpc<string>("invite_join", { p_token: invite });
      setSelectedBoard(board);
      clearInvite();
      router.push("/leaderboards");
      notify("You joined the leaderboard.");
    } catch (err) { setInviteError(errorText(err)); }
    finally { setInviteBusy(false); }
  };

  return <>
    {path === "/forgot-password" || path === "/reset-password"
      ? <PasswordRecovery key={path} mode={path === "/forgot-password" ? "request" : "reset"} session={session}
        verified={recoveryVerified} onComplete={() => { rememberRecovery(null); setRecoveryVerified(false); }} onInstall={() => setShowInstall(true)} />
      : session === undefined ? <div className="initial-loading"><Brand onInstall={() => setShowInstall(true)} /><p role="status">{t("Opening your planner…", "جارٍ فتح مخططك…")}</p></div>
      : session ? <PlannerApp key={session.user.id}
        session={session} path={path} onInstall={() => setShowInstall(true)} install={install}
        selectedBoard={selectedBoard} onBoard={setSelectedBoard} notice={notify}
        invite={inviteUI} onJoin={join} onDismissInvite={clearInvite} />
        : <Auth inviteName={inviteName} invitePending={!!invite} onInstall={() => setShowInstall(true)} />}
    {showInstall && <InstallDialog install={install} onClose={() => setShowInstall(false)}
      signedIn={!!session} openNotifications={() => { setShowInstall(false); router.push("/settings"); }} />}
    {notice && <div className={`toast ${notice.error ? "toast-error" : ""}`} role={notice.error ? "alert" : "status"}>
      {notice.error ? <Bell size={18} /> : <Check size={18} />}<span>{translate(notice.message)}</span>
      <button className="icon-button" aria-label={t("Dismiss message", "إغلاق الرسالة")} onClick={() => setNotice(null)}><X size={18} /></button>
    </div>}
  </>;
}

function PlannerApp({ session, path, onInstall, install, selectedBoard, onBoard, notice, invite, onJoin, onDismissInvite }: {
  session: Session; path: string; onInstall: () => void; install: ReturnType<typeof useInstall>;
  selectedBoard: string | null; onBoard: (id: string | null) => void; notice: (message: string, error?: boolean) => void;
  invite: { name: string | null; error: string; busy: boolean } | null;
  onJoin: () => Promise<void>; onDismissInvite: () => void;
}) {
  const { t, translate } = useLanguage();
  const router = useRouter();
  const isGuest = session.user.is_anonymous === true;
  const [clock, setClock] = useState(() => Date.now());
  const [localZone] = useState(deviceZone);
  const [data, setData] = useState<Workspace | null>(null);
  const [resetVersions, setResetVersions] = useState<Partial<Record<ResetSection, number>>>({});
  const [isOwner, setIsOwner] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [focusTaskId, setFocusTaskId] = useState<string | null>(null);
  const [routineDay, setRoutineDay] = useState<RoutineDayDraft | null>(null);
  const consumeRoutineDay = useCallback(() => setRoutineDay(null), []);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [calendarView, setCalendarView] = useState<CalendarView>("month");
  const [loadError, setLoadError] = useState("");
  const [pending, setPending] = useState(new Set<string>());
  const updating = useRef(new Set<string>());
  const [push, setPush] = useState<PushStatus | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [alert, setAlert] = useState<Alert | null>(null);
  const [snoozing, setSnoozing] = useState(false);
  const seenAlerts = useRef(new Set<string>());
  const audio = useRef<AudioContext | null>(null);
  const request = useRef(0);
  const signupName = session.user.user_metadata.display_name;
  const settings = data?.settings ?? {
    ...initialSettings,
    display_name: typeof signupName === "string" ? signupName.trim().slice(0, 60) || initialSettings.display_name : initialSettings.display_name,
    timezone: localZone,
  };
  const today = dateKey(new Date(clock), settings.timezone);
  const activeDate = anchor ?? today;
  const accessToken = session.access_token;
  useEffect(() => {
    if (isGuest) return;
    let active = true;
    let inFlight = false;
    let retry: number | undefined;
    let retryDelay = 1000;
    async function refreshOwner() {
      if (!active || inFlight || document.visibilityState === "hidden") return;
      window.clearTimeout(retry);
      inFlight = true;
      try {
        const catalog = await loadProStatus();
        if (active) {
          setIsOwner(catalog.is_owner === true);
          retryDelay = 1000;
        }
      } catch {
        // A connection failure does not change a previously verified role.
        if (active) {
          retry = window.setTimeout(() => { void refreshOwner(); }, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 30000);
        }
      } finally { inFlight = false; }
    }
    void refreshOwner();
    window.addEventListener("focus", refreshOwner);
    window.addEventListener("online", refreshOwner);
    window.addEventListener("pageshow", refreshOwner);
    document.addEventListener("visibilitychange", refreshOwner);
    return () => {
      active = false;
      window.clearTimeout(retry);
      window.removeEventListener("focus", refreshOwner);
      window.removeEventListener("online", refreshOwner);
      window.removeEventListener("pageshow", refreshOwner);
      document.removeEventListener("visibilitychange", refreshOwner);
    };
  }, [accessToken, isGuest]);
  const from = [addDays(today, -16), addDays(activeDate, -48)].sort()[0];
  const to = [addDays(today, 45), addDays(activeDate, 49)].sort().at(-1)!;
  // Two windows make distant calendar dates available without generating the days in between.
  const separateWindows = Date.parse(to) - Date.parse(from) > 110 * 86400000;

  const refresh = useCallback(async () => {
    const sequence = ++request.current;
    try {
      const calls = separateWindows
        ? [rpc<Workspace>("workspace", { p_from: addDays(today, -16), p_to: addDays(today, 40) }),
            rpc<Workspace>("workspace", { p_from: addDays(activeDate, -44), p_to: addDays(activeDate, 46) })]
        : [rpc<Workspace>("workspace", { p_from: from, p_to: to })];
      const [main, extra] = await Promise.all(calls);
      if (request.current !== sequence) return;
      const combined = extra ? [...new Map([...main.items, ...extra.items].map((item) => [item.id, item])).values()] : main.items;
      setData({ ...main, items: combined });
      setLoadError("");
    } catch (err) {
      if (request.current === sequence) setLoadError(errorText(err));
    }
  }, [activeDate, from, separateWindows, to, today]);

  useEffect(() => { void refresh(); }, [refresh, selectedBoard]);
  useEffect(() => {
    const update = () => {
      setClock(Date.now());
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = window.setInterval(() => setClock(Date.now()), 15000);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
    };
  }, [refresh]);

  const sound = settings.sound;
  const initAudio = useCallback(() => {
    if (!audio.current && "AudioContext" in window) audio.current = new AudioContext();
    if (audio.current?.state === "suspended") void audio.current.resume().catch(() => {});
  }, []);

  useEffect(() => {
    if (!sound) return;
    document.addEventListener("pointerdown", initAudio);
    document.addEventListener("keydown", initAudio);
    return () => {
      document.removeEventListener("pointerdown", initAudio);
      document.removeEventListener("keydown", initAudio);
    };
  }, [sound, initAudio]);

  useEffect(() => () => {
    void audio.current?.close().catch(() => {});
    audio.current = null;
  }, []);

  useEffect(() => {
    const seenKey = `routinee-alerts-v1-${session.user.id}`;
    let alive = true;
    try {
      const saved = JSON.parse(localStorage.getItem(seenKey) ?? "[]") as unknown;
      if (Array.isArray(saved)) for (const id of saved) if (typeof id === "string") seenAlerts.current.add(id);
    } catch { /* Storage can be blocked by the browser. */ }

    function show(entry: Alert) {
      if (!alive || document.visibilityState !== "visible" || seenAlerts.current.has(entry.id)) return;
      seenAlerts.current.add(entry.id);
      try { localStorage.setItem(seenKey, JSON.stringify([...seenAlerts.current].slice(-120))); } catch {}
      setAlert(entry);
      const context = audio.current;
      if (sound && context?.state === "running") {
        const tone = context.createOscillator();
        const volume = context.createGain();
        const now = context.currentTime;
        tone.frequency.setValueAtTime(740, now);
        volume.gain.setValueAtTime(0.11, now);
        volume.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
        tone.connect(volume).connect(context.destination);
        tone.start(now);
        tone.stop(now + 0.3);
      }
    }

    let polling = false;
    async function poll() {
      if (polling || document.visibilityState !== "visible") return;
      polling = true;
      try {
        const entries = await rpc<Alert[]>("due_alerts");
        const entry = entries?.find((item) => !seenAlerts.current.has(item.id));
        if (entry) show(entry);
      } catch { /* The next poll retries transient failures. */ }
      finally { polling = false; }
    }

    function receive(event: MessageEvent) {
      const payload = event.data;
      if (payload?.type !== "routinee-reminder" || typeof payload.id !== "string") return;
      if (payload.kind === "test") show({ id: payload.id, kind: "test", title: "Test notification received", body: payload.body });
      else void poll();
    }

    const worker = navigator.serviceWorker;
    worker?.addEventListener("message", receive);
    document.addEventListener("visibilitychange", poll);
    const timer = window.setInterval(poll, 15000);
    void poll();
    return () => {
      alive = false;
      worker?.removeEventListener("message", receive);
      document.removeEventListener("visibilitychange", poll);
      window.clearInterval(timer);
    };
  }, [session.user.id, sound]);

  useEffect(() => {
    if (path !== "/settings" || !accessToken) return;
    let stale = false;
    const update = () => pushStatus(accessToken).then(
      (value) => { if (!stale) setPush(value); },
      () => { if (!stale) setPush({ permission: "unsupported", subscribed: false, configured: false, supported: false }); },
    );
    void update();
    window.addEventListener("focus", update);
    return () => { stale = true; window.removeEventListener("focus", update); };
  }, [path, accessToken]);

  async function notifications(action: "enable" | "disable" | "test") {
    setPushBusy(true);
    try {
      if (action === "enable") {
        await enablePush(accessToken);
        notice("Notifications enabled on this device.");
      } else if (action === "disable") {
        await disablePush(accessToken);
        notice("Notifications disabled on this device.");
      } else {
        const result = await sendTestPush(accessToken);
        notice(result.accepted ? "Test accepted by the push service. Look for the notification on this device." : "The push service declined the test.", !result.accepted);
        return result.accepted;
      }
      return true;
    } catch (err) { notice(errorText(err), true); return false; }
    finally {
      try { setPush(await pushStatus(accessToken)); } catch {}
      setPushBusy(false);
    }
  }

  async function snooze(minutes: number) {
    if (!alert || snoozing || alert.kind === "test") return;
    setSnoozing(true);
    try {
      await rpc("reminder_snooze", { p_id: alert.id, p_minutes: minutes });
      setAlert(null);
      notice(t(`Reminder snoozed for ${minutes} minutes.`, `تم تأجيل التذكير ${minutes} دقيقة.`));
    } catch (error) { notice(errorText(error), true); }
    finally { setSnoozing(false); }
  }

  async function signOut() {
    if (isGuest && !window.confirm(t("Leaving guest mode will make your guest work inaccessible. Continue?", "مغادرة وضع الضيف ستجعل عملك كضيف غير قابل للوصول. هل تريد المتابعة؟"))) return;
    setPushBusy(true);
    try {
      // disablePush attempts to unsubscribe locally even if the server is unreachable.
      const stopped = await disablePush(accessToken).then(() => true, () => false);
      const result = await supabase!.auth.signOut({ scope: "local" });
      if (result.error) throw result.error;
      if (!stopped) notice("Signed out. If Routinee notifications still appear, remove their permission in browser settings.", true);
      router.replace("/");
    } catch (err) { notice(errorText(err), true); }
    finally { setPushBusy(false); }
  }

  async function saveSettings(value: Settings) {
    if (value.sound) initAudio();
    await rpc("save_settings", { p_data: value });
    setData((current) => current && { ...current, settings: value });
    setAnchor(null);
    notice("Settings saved.");
    await refresh();
  }

  async function toggle(item: Item) {
    if (updating.current.has(item.id)) return;
    updating.current.add(item.id);
    setPending(new Set(updating.current));
    try {
      await rpc("complete_task", { p_id: item.id, p_complete: !item.completed_at });
      notice(item.completed_at ? "Task completion undone." : "Task complete. 10 points added.");
      await refresh();
    } catch (err) { notice(errorText(err), true); }
    finally { updating.current.delete(item.id); setPending(new Set(updating.current)); }
  }

  async function moveToDay(item: Item, day: string) {
    await rpc("move_task", {
      p_id: item.id,
      p_expected_date: item.date,
      p_day: day,
      p_timezone: settings.timezone,
    });
    await refresh();
  }

  function planNextWeek() {
    setAnchor(addDays(startOfWeek(today), 7));
    setCalendarView("week");
    router.push("/calendar");
  }

  const actions = {
    onAdd: (kind: Kind, date = today) => setEditor({ type: "item", kind, date }),
    onEdit: (item: Item) => setEditor({ type: "item", kind: item.kind, date: item.date, item }),
    onToggle: toggle,
    onFocus: (item: Item) => { setFocusTaskId(item.id); router.push("/focus"); },
    onSaveDay: (day: string, items: Item[]) => {
      const time = new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      const tasks = items.filter(item => item.kind === "task").map(item => ({
        title: item.title, end_time: time.format(new Date(item.ends_at)), notes: item.notes, reminder: item.reminder,
      }));
      if (!tasks.length) return;
      setRoutineDay({ day, tasks });
      router.push("/routines");
    },
    pending,
  };

  const view = data ?? emptyWorkspace;
  const workspaceProps = { today, now: clock, zone: settings.timezone, ...actions };
  function onSectionReset(section: ResetSection, message: string) {
    setResetVersions(previous => ({ ...previous, [section]: (previous[section] ?? 0) + 1 }));
    if (section === "focus") setFocusTaskId(null);
    if (section === "routines") setRoutineDay(null);
    if (section === "tasks" || section === "calendar") {
      setData(previous => previous && { ...previous, items: previous.items.filter(item => section === "tasks" && item.kind === "event") });
      setAlert(previous => previous && (previous.kind === "task" || previous.kind === "event" && section === "calendar") ? null : previous);
      setRoutineDay(null);
      setFocusTaskId(null);
      void refresh();
    }
    if (section === "goals") {
      setData(previous => previous && { ...previous, goals: [], items: previous.items.map(item => ({ ...item, goal_id: null, goal_amount: null })) });
      void refresh();
    }
    notice(message);
    window.requestAnimationFrame(() => document.getElementById("planner-main")?.focus({ preventScroll: true }));
  }

  const resetSection = resetSections[path];
  const renderReset = (disabled = false) => resetSection && <SectionReset key={resetSection} section={resetSection}
    userId={session.user.id} disabled={disabled} onReset={onSectionReset} />;
  const resetAction = renderReset();
  return <div className="app-shell">
    <a className="skip-link" href="#planner-main">{t("Skip to content", "انتقل إلى المحتوى")}</a>
    <aside className="sidebar">
      <Brand onInstall={onInstall} />
      <nav aria-label={t("Main navigation", "التنقل الرئيسي")}>{sections.map(({ label, arabic, path: href, icon: Icon }) =>
        <Link className="side-link" href={href} aria-current={path === href ? "page" : undefined} key={href}><Icon size={20} />{t(label, arabic)}</Link>)}
        <Link className="side-link" href="/review" aria-current={path === "/review" ? "page" : undefined}><ListChecks size={20} /> {t("Weekly review", "المراجعة الأسبوعية")}</Link>
        <Link className="side-link" href="/focus" aria-current={path === "/focus" ? "page" : undefined}><Timer size={20} /> {t("Focus session", "جلسة تركيز")}</Link>
        <Link className="side-link" href="/routines" aria-current={path === "/routines" ? "page" : undefined}><ListChecks size={20} /> {t("Routine templates", "قوالب الروتين")}</Link>
        <Link className="side-link" href="/habits" aria-current={path === "/habits" ? "page" : undefined}><Check size={20} /> {t("Habit tracking", "متابعة العادات")}</Link>
        {isOwner && <Link className="side-link" href="/pro" aria-current={path === "/pro" ? "page" : undefined}><Crown size={20} /> {t("Pro management", "إدارة برو")}</Link>}
      </nav>
      <div className="sidebar-footer">
        <LanguageSwitch />
        <Link className="side-link" href="/settings" aria-current={path === "/settings" ? "page" : undefined}><SettingsIcon size={20} /> {t("Settings", "الإعدادات")}</Link>
        <div className="profile"><span aria-hidden="true">{settings.display_name.slice(0, 1).toUpperCase()}</span><strong>{settings.display_name}</strong></div>
      </div>
    </aside>
    <header className="mobile-header">
      <Brand onInstall={onInstall} />
      <div className="mobile-header-actions"><LanguageSwitch compact /><Link className="icon-button" href="/settings" aria-label={t("Settings", "الإعدادات")} aria-current={path === "/settings" ? "page" : undefined}><SettingsIcon size={22} /></Link></div>
      {isOwner && <nav className="mobile-owner-nav" aria-label={t("Owner navigation", "أدوات المالك")}>
        <Link className="side-link" href="/pro" aria-current={path === "/pro" ? "page" : undefined}><Crown size={20} /> {t("Pro management", "إدارة برو")}</Link>
      </nav>}
    </header>
    <main id="planner-main" tabIndex={-1} className="workspace">
      <SaveIndicator userId={session.user.id} />
      {isGuest && <div className="guest-banner panel"><div><strong>{t("Guest mode", "وضع الضيف")}</strong><p>{t("Your planner is private to this guest session. Creating an account starts a new planner; guest work will not transfer.", "مخططك خاص بجلسة الضيف هذه. سيبدأ إنشاء الحساب مخططًا جديدًا ولن ينتقل عمل الضيف إليه.")}</p></div><button className="button secondary" onClick={signOut}>{t("Create account", "إنشاء حساب")}</button></div>}
      {loadError && <div className="load-error panel" role="alert"><p>{t("Could not load your planner.", "تعذر تحميل مخططك.")} {translate(loadError)}</p><Retry onClick={refresh} /></div>}
      {alert && <div className="reminder-banner" role="status">
        <Bell size={21} /><div><strong>{alert.kind === "test" ? t("Test notification received", "تم استلام الإشعار التجريبي") : alert.title}</strong><p>{alert.body ? translate(alert.body) : alert.kind === "task" ? t("Task reminder", "تذكير بمهمة") : t("Calendar reminder", "تذكير بموعد")}</p>
          {alert.kind !== "test" && <div className="reminder-snooze" aria-label={t("Snooze reminder", "تأجيل التذكير")}>{[5, 15, 60].map(minutes => <button key={minutes} className="button secondary" disabled={snoozing} onClick={() => snooze(minutes)}>{t(`Snooze ${minutes} min`, `تأجيل ${minutes} د`)}</button>)}</div>}
        </div>
        <button className="icon-button" aria-label={t("Dismiss reminder", "إغلاق التذكير")} onClick={() => setAlert(null)}><X size={18} /></button>
      </div>}
      {!data ? (!loadError && <p className="loading" role="status">{t("Loading your planner…", "جارٍ تحميل مخططك…")}</p>)
        : path === "/goals" ? <Goals goals={view.goals} today={today} onAdd={() => setEditor({ type: "goal" })} onEdit={(goal) => setEditor({ type: "goal", goal })} resetAction={resetAction} />
        : path === "/calendar" ? <Calendar items={view.items} anchor={activeDate} onDate={setAnchor} view={calendarView} onView={setCalendarView} resetAction={resetAction} {...workspaceProps} />
        : path === "/review" ? isGuest ? <GuestLocked feature="Weekly Review" arabic="المراجعة الأسبوعية" onLeave={signOut} /> : <WeeklyReview key={resetVersions.review} today={today} zone={settings.timezone} onPlanNextWeek={planNextWeek} resetAction={resetAction} />
        : path === "/pro" ? isGuest ? <GuestLocked feature="Pro" arabic="Pro" onLeave={signOut} /> : <ProManagementPage notice={notice} />
        : path === "/routines" ? <RoutineTemplatesPage key={resetVersions.routines} userId={session.user.id} zone={settings.timezone} today={today} onApplied={refresh} initialDay={routineDay} onDayConsumed={consumeRoutineDay} resetAction={resetAction} />
        : path === "/habits" ? <HabitsPage key={resetVersions.habits} userId={session.user.id} zone={settings.timezone} resetAction={resetAction} />
        : path === "/focus" ? <FocusPage key={resetVersions.focus} userId={session.user.id} tasks={view.items.filter(item => item.kind === "task" && !item.completed_at)} selectedTaskId={focusTaskId} zone={settings.timezone} resetAction={resetAction} />
        : path === "/ai" ? isGuest ? <GuestLocked feature="AI coach" arabic="المدرّب الذكي" onLeave={signOut} /> : <CoachPage key={resetVersions.chats} userId={session.user.id} onPlanApplied={refresh} resetAction={renderReset} />
        : path === "/leaderboards" ? <Leaderboards boards={view.boards} selected={selectedBoard} zone={settings.timezone} onSelect={onBoard} onCreate={async (name, zone) => {
          const id = await rpc<string>("board_create", { p_name: name, p_timezone: zone });
          onBoard(id); notice("Leaderboard created."); await refresh();
        }} onRemove={async (id) => {
          onBoard(null);
          setData((current) => current ? { ...current, boards: current.boards.filter((entry) => entry.id !== id) } : current);
          await refresh();
        }} notice={notice} />
        : path === "/settings" ? <SettingsPage key={settings.timezone} settings={settings} onSave={saveSettings} guest={isGuest}
          push={push} ios={install.ios} standalone={install.standalone} pushBusy={pushBusy}
          onEnable={() => { void notifications("enable"); }} onDisable={() => { void notifications("disable"); }} onTest={() => notifications("test")}
          onSignOut={signOut} onInstall={onInstall} />
        : <Home key={`${resetVersions.tasks ?? 0}:${resetVersions.calendar ?? 0}`} data={view} onCalendar={() => { setAnchor(null); setCalendarView("month"); router.push("/calendar"); }}
          onMove={moveToDay} resetAction={resetAction} {...workspaceProps} />}
    </main>
    <nav className="bottom-nav" aria-label={t("Mobile navigation", "التنقل على الهاتف")}>{sections.map(({ label, arabic, path: href, icon: Icon }) =>
      <Link href={href} aria-label={t(label, arabic)} aria-current={path === href ? "page" : undefined} key={href}><Icon size={21} /><span>{t(label === "Leaderboards" ? "Boards" : label, label === "Leaderboards" ? "الترتيب" : arabic)}</span></Link>)}</nav>
    {editor?.type === "item" && <ItemEditor kind={editor.kind} item={editor.item} date={editor.date}
      zone={settings.timezone} goals={view.goals} onClose={() => setEditor(null)}
      onSave={async (scope: Scope, values) => {
        await rpc("save_item", { p_id: editor.item?.id ?? null, p_scope: scope, p_data: values });
        setEditor(null); notice(editor.kind === "task" ? "Task saved." : "Event saved."); await refresh();
      }}
      onDelete={async (scope: Scope) => {
        await rpc("delete_item", { p_id: editor.item?.id, p_scope: scope });
        setEditor(null); notice(editor.kind === "task" ? "Task deleted." : "Event deleted."); await refresh();
      }} />}
    {editor?.type === "goal" && <GoalEditor goal={editor.goal} onClose={() => setEditor(null)} onSave={async (values) => {
      await rpc("save_goal", { p_id: editor.goal?.id ?? null, p_data: values });
      setEditor(null); notice("Goal saved."); await refresh();
    }} />}
    {invite && <Dialog title={t("Leaderboard invitation", "دعوة إلى لوحة ترتيب")} onClose={onDismissInvite}>
      <div className="invite-dialog">
        {invite.name && <>
          <div className="invite-preview"><Trophy size={24} /><strong>{invite.name}</strong></div>
          <p>{t("Your display name and task points will appear on this private leaderboard after you join.", "سيظهر اسمك ونقاط مهامك على لوحة الترتيب الخاصة بعد الانضمام.")}</p>
        </>}
        {invite.error ? <p className="form-error" role="alert">{translate(invite.error)}</p> : !invite.name && <p role="status">{t("Opening invitation…", "جارٍ فتح الدعوة…")}</p>}
        <div className="form-actions">
          <button className="button secondary" onClick={onDismissInvite}>{t("Cancel", "إلغاء")}</button>
          <button className="button primary" disabled={!invite.name || invite.busy} onClick={onJoin}>{invite.busy ? t("Joining…", "جارٍ الانضمام…") : t("Join leaderboard", "انضم إلى لوحة الترتيب")}</button>
        </div>
      </div>
    </Dialog>}
  </div>;
}
