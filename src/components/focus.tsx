"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Coffee, History, Pause, Play, RefreshCw, Square, Timer } from "lucide-react";
import { useLanguage } from "@/components/language";
import { Dialog, Empty } from "@/components/primitives";
import { anchorFocusStatus, breakRemainingSeconds, focusClockText, focusRemainingSeconds, type FocusAnchor, type FocusStatus } from "@/lib/focus";
import { errorText, rpc, supabase } from "@/lib/supabase";
import { dateKey, formatDate, startOfWeek, type Item } from "@/lib/model";
import "./focus.css";

type Operation = "refresh" | "start" | "pause" | "resume" | "stop";
type Failure = { kind: "account" | "load" | "action"; message: string };
class AccountChangedError extends Error {}

async function checkAccount(expectedUserId: string) {
  if (!supabase) throw new AccountChangedError();
  const { data, error } = await supabase.auth.getSession();
  if (error || data.session?.user.id !== expectedUserId) throw new AccountChangedError();
}

export function FocusPage({ userId, tasks = [], selectedTaskId = null, zone = "UTC", resetAction }: {
  userId: string; tasks?: Item[]; selectedTaskId?: string | null; zone?: string; resetAction?: ReactNode;
}) {
  const { t, locale, translate } = useLanguage();
  const [saved, setSaved] = useState<{ owner: string; anchor: FocusAnchor } | null>(null);
  const [minutes, setMinutes] = useState(25);
  const [taskId, setTaskId] = useState(selectedTaskId ?? "");
  const taskChoice = useRef(taskId);
  taskChoice.current = taskId;
  const [taskTotals, setTaskTotals] = useState<{ task_id: string | null; task_title: string | null; focused_seconds: number }[] | null>(null);
  const [totalsError, setTotalsError] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [pending, setPending] = useState<Operation | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [stopping, setStopping] = useState(false);
  const alive = useRef(false);
  const accountEpoch = useRef(0);
  const requestSequence = useRef(0);
  const actionLock = useRef(false);
  const refreshLock = useRef(false);
  const expiryRefresh = useRef("");

  const requestStatus = useCallback(async (operation: Operation = "refresh", sessionId?: string, duration = 25) => {
    const mutation = operation !== "refresh";
    if (!alive.current || actionLock.current || (!mutation && refreshLock.current)) return false;
    if (mutation) actionLock.current = true;
    else refreshLock.current = true;
    const sequence = ++requestSequence.current;
    const epoch = accountEpoch.current;
    const valid = () => alive.current && sequence === requestSequence.current && epoch === accountEpoch.current;
    setPending(operation);
    try {
      await checkAccount(userId);
      if (!valid()) return false;
      const result = await rpc<FocusStatus>(operation === "refresh" ? "focus_status" : `focus_${operation}`,
        operation === "start" ? { p_minutes: duration, p_task: taskChoice.current || null, p_expected_user: userId }
          : mutation ? { p_session: sessionId } : {});
      const receivedAt = Date.now();
      // The auth subscription invalidates work immediately on account changes;
      // verify again as well before exposing any returned account data.
      await checkAccount(userId);
      if (!valid()) return false;
      setSaved({ owner: userId, anchor: anchorFocusStatus(result, receivedAt) });
      setNow(receivedAt);
      setFailure(null);
      if (operation === "stop" || !result.current) setStopping(false);
      return true;
    } catch (error) {
      if (!valid()) return false;
      if (error instanceof AccountChangedError) {
        setSaved(null);
        setStopping(false);
        setFailure({ kind: "account", message: "" });
      } else setFailure({ kind: mutation ? "action" : "load", message: errorText(error) });
      return false;
    } finally {
      // An older refresh must not release a newer action's lock or spinner.
      if (epoch === accountEpoch.current) {
        if (mutation) actionLock.current = false;
        else refreshLock.current = false;
        if (valid()) setPending(null);
      }
    }
  }, [userId]);

  useEffect(() => {
    alive.current = true;
    accountEpoch.current++;
    requestSequence.current++;
    actionLock.current = false;
    refreshLock.current = false;
    expiryRefresh.current = "";
    setSaved(null); setFailure(null); setStopping(false); setPending(null);
    const subscription = supabase?.auth.onAuthStateChange((_event, session) => {
      if (session?.user.id === userId) return;
      accountEpoch.current++;
      requestSequence.current++;
      actionLock.current = false;
      refreshLock.current = false;
      setSaved(null); setStopping(false); setPending(null);
      setFailure({ kind: "account", message: "" });
    }).data.subscription;
    void requestStatus();
    function returnToPage() {
      if (document.visibilityState === "hidden") return;
      setNow(Date.now());
      void requestStatus();
    }
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    const synchronize = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void requestStatus();
    }, 30_000);
    document.addEventListener("visibilitychange", returnToPage);
    window.addEventListener("focus", returnToPage);
    window.addEventListener("pageshow", returnToPage);
    return () => {
      alive.current = false;
      accountEpoch.current++;
      requestSequence.current++;
      subscription?.unsubscribe();
      window.clearInterval(clock);
      window.clearInterval(synchronize);
      document.removeEventListener("visibilitychange", returnToPage);
      window.removeEventListener("focus", returnToPage);
      window.removeEventListener("pageshow", returnToPage);
    };
  }, [requestStatus, userId]);

  const anchor = saved?.owner === userId ? saved.anchor : null;
  const status = anchor?.status;
  const current = status?.current;
  const remaining = anchor ? focusRemainingSeconds(anchor, now) : minutes * 60;
  const breakSeconds = anchor ? breakRemainingSeconds(anchor, now) : 0;
  const onBreak = !current && breakSeconds > 0;
  const busy = pending !== null && pending !== "refresh";
  const number = new Intl.NumberFormat(locale);
  const shownSeconds = current ? remaining : onBreak ? breakSeconds : minutes * 60;
  const progress = current ? Math.min(100, Math.max(0, (1 - remaining / current.target_seconds) * 100))
    : onBreak ? Math.max(0, (1 - breakSeconds / 300) * 100) : 0;

  useEffect(() => { if (selectedTaskId) setTaskId(selectedTaskId); }, [selectedTaskId]);

  useEffect(() => {
    if (!status) return;
    let canceled = false;
    const epoch = accountEpoch.current;
    const valid = () => !canceled && alive.current && accountEpoch.current === epoch;
    const day = dateKey(status.server_now, zone);
    void (async () => {
      try {
        await checkAccount(userId);
        if (!valid()) return;
        const rows = await rpc<typeof taskTotals>("focus_task_totals", { p_from: startOfWeek(day), p_to: day, p_timezone: zone });
        await checkAccount(userId);
        if (valid()) { setTaskTotals(rows); setTotalsError(false); }
      } catch { if (valid()) { setTaskTotals(null); setTotalsError(true); } }
    })();
    return () => { canceled = true; };
  }, [status, userId, zone]);

  useEffect(() => {
    if (!current || current.state !== "running" || remaining > 0 || pending) return;
    const key = `${current.id}:${current.deadline}`;
    if (expiryRefresh.current === key) return;
    expiryRefresh.current = key;
    // Only the server finalizes a session and saves its focused time.
    void requestStatus();
  }, [current, remaining, pending, requestStatus]);

  function durationLabel(seconds: number) {
    if (seconds > 0 && seconds < 60) return t("Less than 1 min", "أقل من دقيقة");
    const total = Math.floor(Math.max(0, seconds) / 60);
    const hours = Math.floor(total / 60);
    const rest = total % 60;
    if (!hours) return t(`${number.format(total)} min`, `${number.format(total)} د`);
    return t(`${number.format(hours)} h${rest ? ` ${number.format(rest)} min` : ""}`,
      `${number.format(hours)} س${rest ? ` ${number.format(rest)} د` : ""}`);
  }

  function dateLabel(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
  }

  const generalFailure = failure?.kind === "account"
    ? t("Your account changed. Sign in again to open your focus sessions.", "تغيّر حسابك. سجّل الدخول مجددًا لفتح جلسات التركيز.")
    : failure?.kind === "action"
      ? t("Your focus session could not be updated. Check your connection and try again.", "تعذّر تحديث جلسة التركيز. تحقّق من اتصالك وحاول مجددًا.")
      : t("Your focus sessions could not be loaded. Check your connection and try again.", "تعذّر تحميل جلسات التركيز. تحقّق من اتصالك وحاول مجددًا.");
  const translatedFailure = failure?.message ? translate(failure.message) : "";
  const failureMessage = translatedFailure && translatedFailure !== failure?.message ? translatedFailure : generalFailure;

  return <div className="focus-page">
    <section className="page-heading focus-heading">
      <div><h1>{t("Focus", "التركيز")}</h1><p>{t("Make room for one thing at a time.", "امنح اهتمامك لشيء واحد في كل مرة.")}</p></div>
      <div className="button-group">{resetAction}<button type="button" className="icon-button" aria-label={t("Refresh focus", "تحديث التركيز")} disabled={pending !== null} onClick={() => void requestStatus()}><RefreshCw aria-hidden="true" /></button></div>
    </section>

    {failure && <div className="focus-error" role="alert"><p>{failureMessage}</p>
      {failure.kind !== "account" && <button type="button" className="button secondary" disabled={pending !== null} onClick={() => void requestStatus()}>{t("Try again", "المحاولة مجددًا")}</button>}
    </div>}

    {!status ? <section className="panel focus-loading" aria-busy={!failure}>
      <Timer aria-hidden="true" /><p>{failure ? t("Your sessions will appear here when you reconnect.", "ستظهر جلساتك هنا عند استعادة الاتصال.") : t("Opening your focus sessions…", "جارٍ فتح جلسات التركيز…")}</p>
    </section> : <>
      <div className="focus-layout">
        <section className={`panel focus-timer${onBreak ? " is-break" : ""}`} aria-labelledby="focus-timer-heading">
          <div className="focus-state" aria-live="polite">
            {onBreak ? <Coffee aria-hidden="true" /> : <Timer aria-hidden="true" />}
            <h2 id="focus-timer-heading">{current?.state === "paused" ? t("Paused", "متوقف مؤقتًا")
              : current ? remaining ? t("Time to focus", "حان وقت التركيز") : t("Finishing your session…", "جارٍ إنهاء جلستك…")
                : onBreak ? t("Time for a break", "حان وقت الاستراحة") : t("Ready when you are", "ابدأ عندما تكون مستعدًا")}</h2>
          </div>
          <p className="focus-task">{current?.task_title || t("One session. One clear focus.", "جلسة واحدة وتركيز واضح.")}</p>
          <label className="focus-task-picker">{t("Focus task", "مهمة التركيز")}
            <select aria-label={t("Focus task", "مهمة التركيز")} value={current ? current.task_id ?? "" : taskId} disabled={!!current || busy} onChange={event => setTaskId(event.target.value)}>
              <option value="">{t("General focus", "تركيز عام")}</option>
              {((current?.task_id && !tasks.some(task => task.id === current.task_id)) || (!current && taskId && !tasks.some(task => task.id === taskId))) && <option value={current?.task_id ?? taskId}>{current?.task_title ?? t("Selected task unavailable — choose another", "المهمة المحددة غير متاحة — اختر غيرها")}</option>}
              {tasks.map(task => <option key={task.id} value={task.id}>{task.title} · {formatDate(task.date, { month: "short", day: "numeric" }, locale)}</option>)}
            </select>
          </label>
          <div className="focus-clock-wrap">
            <svg className="focus-ring" viewBox="0 0 220 220" aria-hidden="true"><circle className="focus-ring-track" cx="110" cy="110" r="101" /><circle className="focus-ring-value" cx="110" cy="110" r="101" pathLength="100" strokeDasharray="100" strokeDashoffset={100 - progress} /></svg>
            <div className="focus-clock-copy"><p className="focus-clock" data-focus-clock="" role="timer" aria-label={t("Time remaining", "الوقت المتبقي")} aria-live="off" dir="ltr">{focusClockText(shownSeconds, locale)}</p><span>{onBreak ? t("break remaining", "متبقي للاستراحة") : t("remaining", "متبقي")}</span></div>
          </div>
          <div className="focus-duration" role="group" aria-label={t("Session length", "مدة الجلسة")}>
            {[15, 25, 50].map(value => <button type="button" key={value} aria-pressed={current ? current.target_seconds === value * 60 : minutes === value} disabled={!!current || busy}
              onClick={() => setMinutes(value)}>{t(`${number.format(value)} min`, `${number.format(value)} د`)}</button>)}
          </div>
          <div className="focus-actions">
            {current ? <>
              <button type="button" className="button primary" disabled={busy || (current.state === "running" && remaining === 0)} onClick={() => void requestStatus(current.state === "paused" ? "resume" : "pause", current.id)}>
                {current.state === "paused" ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                {pending === "pause" || pending === "resume" ? t("Updating…", "جارٍ التحديث…") : current.state === "paused" ? t("Resume", "متابعة") : t("Pause", "إيقاف مؤقت")}
              </button>
              <button type="button" className="button secondary" disabled={busy || remaining === 0} onClick={() => setStopping(true)}><Square aria-hidden="true" />{t("Stop", "إنهاء")}</button>
            </> : <button type="button" className="button primary focus-start" disabled={busy} onClick={() => void requestStatus("start", undefined, minutes)}><Play aria-hidden="true" />{pending === "start" ? t("Starting…", "جارٍ البدء…") : t("Start focus", "بدء التركيز")}</button>}
          </div>
          <p className="focus-note">{current?.state === "paused" ? t("Paused time does not count toward your focus time.", "لا يُحتسب وقت التوقف المؤقت ضمن وقت تركيزك.")
            : onBreak ? t("You finished a session. Take five minutes, or start again when you’re ready.", "أنهيت جلسة. خذ استراحة لخمس دقائق، أو ابدأ مجددًا عندما تكون مستعدًا.")
              : t("Your session stays in sync when you leave and return.", "تبقى جلستك متزامنة عند المغادرة والعودة.")}</p>
        </section>

        <aside className="focus-summary" aria-label={t("Focused time", "وقت التركيز")}>
          <section className="panel focus-totals">
            <h2>{t("Your focused time", "وقت تركيزك")}</h2>
            <dl><div><dt>{t("Today", "اليوم")}</dt><dd>{durationLabel(status.today_seconds)}</dd></div>
              <div><dt>{t("This week", "هذا الأسبوع")}</dt><dd>{durationLabel(status.week_seconds)}</dd></div>
              <div><dt>{t("Sessions completed today", "الجلسات المكتملة اليوم")}</dt><dd>{number.format(status.completed_today)}</dd></div></dl>
            <p>{t("Saved focus time only. The week starts on Monday in your saved time zone.", "وقت التركيز المحفوظ فقط. يبدأ الأسبوع يوم الإثنين حسب منطقتك الزمنية المحفوظة.")}</p>
          </section>
          <section className="focus-tip"><Coffee aria-hidden="true" /><p>{t("After each completed session, enjoy a five-minute break.", "استمتع باستراحة لخمس دقائق بعد كل جلسة مكتملة.")}</p></section>
        </aside>
      </div>

      <details className="panel focus-by-task">
        <summary>{t("Time by task · this week", "الوقت حسب المهمة · هذا الأسبوع")}</summary>
        {totalsError ? <p>{t("Couldn’t load time by task. Refresh focus to try again.", "تعذّر تحميل الوقت حسب المهمة. حدّث صفحة التركيز للمحاولة مجددًا.")}</p>
          : taskTotals === null ? <p role="status">{t("Loading task totals…", "جارٍ تحميل إجمالي المهام…")}</p>
          : taskTotals.length ? <ul>{taskTotals.map((row, index) => <li key={row.task_id ?? `general-${index}`}><span>{row.task_title || t("General focus", "تركيز عام")}</span><strong>{durationLabel(row.focused_seconds)}</strong></li>)}</ul>
          : <p>{t("Start a focus session to see your time here.", "ابدأ جلسة تركيز لعرض وقتك هنا.")}</p>}
      </details>

      <section className="panel focus-history" aria-labelledby="focus-history-heading">
        <div className="panel-heading"><h2 id="focus-history-heading"><History aria-hidden="true" />{t("Recent sessions", "الجلسات الأخيرة")}</h2><span className="count">{number.format(status.recent.slice(0, 10).length)}</span></div>
        {status.recent.length ? <ul>{status.recent.slice(0, 10).map(session => <li key={session.id}>
          <span className="focus-history-icon">{session.state === "completed" ? <Check aria-hidden="true" /> : <Square aria-hidden="true" />}</span>
          <div className="focus-history-copy"><strong>{session.task_title || t("Focus session", "جلسة تركيز")}</strong><time dateTime={session.ended_at}>{dateLabel(session.ended_at)}</time></div>
          <div className="focus-history-result"><strong>{durationLabel(session.focused_seconds)}</strong><span>{session.state === "completed" ? t("Completed", "مكتملة") : t("Stopped", "مُنتهية مبكرًا")}</span></div>
        </li>)}</ul> : <Empty icon={Timer} title={t("Your first session starts here", "جلستك الأولى تبدأ هنا")} detail={t("Choose a duration and start focusing. Your recent sessions will appear here.", "اختر المدة وابدأ التركيز. ستظهر جلساتك الأخيرة هنا.")} />}
      </section>
    </>}

    {stopping && current && <Dialog title={t("Stop focus?", "إنهاء التركيز؟")} onClose={() => setStopping(false)} dismissible={pending !== "stop"}>
      <div className="focus-stop-dialog"><p>{t("End this session now? The time you focused will be saved.", "هل تريد إنهاء هذه الجلسة الآن؟ سيُحفظ الوقت الذي ركّزت فيه.")}</p>
        {failure?.kind === "action" && <p className="focus-error" role="alert">{failureMessage}</p>}
        <div className="focus-stop-actions"><button type="button" className="button secondary" disabled={pending === "stop"} onClick={() => setStopping(false)}>{t("Keep focusing", "مواصلة التركيز")}</button>
          <button type="button" className="button danger" disabled={pending === "stop"} onClick={() => void requestStatus("stop", current.id)}>{pending === "stop" ? t("Stopping…", "جارٍ الإنهاء…") : t("Stop focus", "إنهاء التركيز")}</button></div>
      </div>
    </Dialog>}
  </div>;
}
