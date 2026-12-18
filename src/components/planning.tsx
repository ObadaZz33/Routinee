"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarArrowDown, CalendarDays, ChevronLeft, ChevronRight, CircleCheck, Crown, Star, Target } from "lucide-react";
import { addDays, dateKey, formatDate, formatTime, itemDate, startOfWeek, type Item } from "@/lib/model";
import { useLanguage } from "@/components/language";
import { errorText, rpc } from "@/lib/supabase";
import { Dialog } from "./primitives";
import { suggestRescheduleDay } from "@/lib/pro-planning.js";
import { useProAccess } from "./use-pro-access";
import { ProWeeklyInsights } from "./pro-weekly-insights";

type DailyPlan = { key: string; ids: string[]; error?: string };

export function useDailyPriorities(day: string, zone: string) {
  const { t } = useLanguage();
  const key = `${day}|${zone}`;
  const [plan, setPlan] = useState<DailyPlan | null>(null);
  const sequence = useRef(0);
  const activeKey = useRef<string | null>(null);
  const current = plan?.key === key ? plan : null;

  const refresh = useCallback(async () => {
    if (activeKey.current !== key) return;
    const request = ++sequence.current;
    try {
      const ids = await rpc<string[]>("daily_priorities", { p_day: day, p_timezone: zone });
      if (request === sequence.current) setPlan({ key, ids });
    } catch {
      if (request === sequence.current) setPlan({ key, ids: [], error: "Could not load your priorities." });
    }
  }, [key, day, zone]);

  useEffect(() => {
    activeKey.current = key;
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      activeKey.current = null;
      sequence.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [key, refresh]);

  async function select(id: string, selected: boolean) {
    const ids = await rpc<string[]>("set_daily_priority", { p_day: day, p_timezone: zone, p_id: id, p_selected: selected });
    if (activeKey.current === key) {
      sequence.current++;
      setPlan({ key, ids });
    }
  }

  return { ids: current?.ids ?? [], ready: current !== null && !current.error,
    error: current?.error ? t(current.error, "تعذّر تحميل أولوياتك.") : undefined, refresh, select };
}

export function ReplanDialog({ today, allItems, todayTasks, overdue, priorities, zone, onMove, onClose }: {
  today: string;
  allItems: Item[];
  todayTasks: Item[];
  overdue: Item[];
  priorities: ReturnType<typeof useDailyPriorities>;
  zone: string;
  onMove: (item: Item, day: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t, locale, translate } = useLanguage();
  const pro = useProAccess();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const [busy, setBusy] = useState(false);
  const updating = useRef(false);
  const [error, setError] = useState("");
  const [moved, setMoved] = useState("");
  const feedback = useRef<HTMLParagraphElement>(null);
  const picked = new Set(priorities.ids);
  const tasks = todayTasks.filter(item => !item.completed_at || picked.has(item.id));
  const dailyEntries = allItems.map(item => ({ id: item.id, date: itemDate(item, zone), kind: item.kind, completed: !!item.completed_at }));
  const tomorrow = addDays(today, 1);

  useEffect(() => {
    if (moved) feedback.current?.focus();
  }, [moved]);

  async function act(item: Item, action: "priority" | "move", day = tomorrow) {
    if (updating.current) return;
    updating.current = true;
    setBusy(true);
    setError("");
    setMoved("");
    try {
      if (action === "priority") {
        await priorities.select(item.id, !picked.has(item.id));
      } else {
        await onMove(item, day);
        await priorities.refresh();
        setMoved(day === tomorrow ? t(`${item.title} moved to tomorrow.`, `نُقلت ${item.title} إلى الغد.`)
          : t(`${item.title} moved to ${formatDate(day, { month: "short", day: "numeric" }, locale)}.`,
            `نُقلت ${item.title} إلى ${formatDate(day, { month: "short", day: "numeric" }, locale)}.`));
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      updating.current = false;
      setBusy(false);
    }
  }

  function taskRow(item: Item, earlier = false) {
    const isPriority = picked.has(item.id);
    const suggestion = earlier && pro.status?.is_pro ? suggestRescheduleDay(today, dailyEntries, item.id) : null;
    const destination = suggestion?.day ?? tomorrow;
    const destinationLabel = formatDate(destination, { weekday: "short", month: "short", day: "numeric" }, locale);
    return <li key={item.id} className="plan-task">
      <div><strong>{item.title}</strong><small>
        {earlier && `${formatDate(dateKey(item.ends_at, zone), { month: "short", day: "numeric" }, locale)} · `}
        {item.completed_at ? t("Done", "مكتملة") : t(`Due ${formatTime(item.ends_at, zone, locale)}`, `الموعد النهائي: ${formatTime(item.ends_at, zone, locale)}`)}
      </small>{suggestion && <small className="pro-suggestion-reason">{t(
        `Suggested lighter day: ${destinationLabel}. ${suggestion.tasks} open tasks and ${suggestion.events} events. Check your availability before moving.`,
        `اليوم الأخف المقترح: ${destinationLabel}. فيه ${number.format(suggestion.tasks)} مهام غير مكتملة و${number.format(suggestion.events)} أحداث. راجع وقتك قبل النقل.`
      )}</small>}</div>
      <div className="plan-actions">
        {!earlier && <button type="button" className="icon-button priority-toggle"
          aria-label={t(`Priority for ${item.title}`, `أولوية ${item.title}`)} aria-pressed={isPriority}
          disabled={busy || !priorities.ready || (!isPriority && picked.size >= 3)}
          onClick={() => void act(item, "priority")}><Star size={20} aria-hidden="true" /></button>}
        {!item.completed_at && <button type="button" className="button secondary" aria-label={t(`Move ${item.title} to ${suggestion ? destinationLabel : "tomorrow"}`, `نقل ${item.title} إلى ${suggestion ? destinationLabel : "الغد"}`)}
          disabled={busy} onClick={() => void act(item, "move", destination)}>{suggestion ? t(`Move to ${destinationLabel}`, `نقل إلى ${destinationLabel}`) : t("Move to tomorrow", "نقل إلى الغد")}</button>}
      </div>
    </li>;
  }

  return <Dialog title={t("Replan today", "إعادة تخطيط اليوم")} onClose={onClose}>
    <div className="replan">
      <p>{t("Choose up to three priorities. Move unfinished tasks when your plans change.", "اختر ما يصل إلى ثلاث أولويات. انقل المهام غير المكتملة عندما تتغيّر خططك.")}</p>
      {pro.status?.is_pro && overdue.length > 0 && <p className="pro-planning-note"><Crown size={16} aria-hidden="true" /> {t("Pro suggests a lighter deadline day for overdue tasks.", "يقترح Pro يومًا أخف للمهام المتأخرة.")}</p>}
      {pro.error && <p className="form-note">{t("Could not check Pro access. Basic replanning is still available.", "تعذّر التحقق من Pro. ما زالت إعادة التخطيط الأساسية متاحة.")} <button type="button" className="button quiet" onClick={() => void pro.refresh()}>{t("Try again", "حاول مجددًا")}</button></p>}
      <div className="replan-summary" role="status"><Star size={17} aria-hidden="true" />
        {priorities.ready ? t(`${number.format(picked.size)} of 3 priorities`, `${number.format(picked.size)} من ${number.format(3)} أولويات`) : priorities.error || t("Loading priorities…", "جارٍ تحميل الأولويات…")}
        {priorities.error && <button type="button" className="button quiet" onClick={() => void priorities.refresh()}>{t("Try again", "المحاولة مجددًا")}</button>}
      </div>
      {moved && <p ref={feedback} tabIndex={-1} className="form-note" role="status">{moved}</p>}
      {error && <p className="form-error" role="alert">{translate(error)}</p>}
      {tasks.length > 0 && <section aria-label={t("Tasks due today", "مهام موعدها اليوم")}><h3>{t("Due today", "موعدها اليوم")}</h3><ul>{tasks.map(item => taskRow(item))}</ul></section>}
      {overdue.length > 0 && <section aria-label={t("Recent overdue tasks", "مهام متأخرة حديثًا")}><h3>{t("Recent overdue", "متأخرة حديثًا")}</h3><ul>{overdue.map(item => taskRow(item, true))}</ul></section>}
      {tasks.length === 0 && overdue.length === 0 && <p className="form-note">{t("You’re caught up. Add a task on Home to plan what’s next.", "أنجزت كل ما عليك. أضف مهمة من الصفحة الرئيسية للتخطيط لخطوتك التالية.")}</p>}
    </div>
  </Dialog>;
}

type WeeklyReport = {
  completed: { id: string; title: string; completed_at: string }[];
  goals: { id: string; title: string; unit: string; current: number; target: number; change: number }[];
  postponed: { id: string; title: string; count: number }[];
};

export function WeeklyReview({ today, zone, onPlanNextWeek, resetAction }: {
  today: string; zone: string; onPlanNextWeek: () => void; resetAction?: ReactNode;
}) {
  const { t, locale } = useLanguage();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const currentWeek = startOfWeek(today);
  const [selectedWeek, setSelectedWeek] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; report?: WeeklyReport; error?: string }>();
  const week = selectedWeek ?? currentWeek;
  const key = `${week}|${zone}|${attempt}`;
  const result = state?.key === key ? state : null;
  const report = result?.report;

  useEffect(() => {
    let active = true;
    rpc<WeeklyReport>("weekly_review", { p_week: week, p_timezone: zone }).then(
      report => { if (active) setState({ key, report }); },
      () => { if (active) setState({ key, error: "Could not load this week’s review." }); },
    );
    return () => { active = false; };
  }, [key, week, zone]);

  const range = `${formatDate(week, { month: "short", day: "numeric" }, locale)} – ${formatDate(addDays(week, 6), { month: "short", day: "numeric", year: "numeric" }, locale)}`;
  return <>
    <section className="page-heading review-heading">
      <div><p className="date-caption">{week === currentWeek ? t("This week", "هذا الأسبوع") : t("Past week", "أسبوع سابق")}</p><h1>{t("Weekly review", "المراجعة الأسبوعية")}</h1></div>
      <div className="button-group">{resetAction}<button type="button" className="button primary" onClick={onPlanNextWeek}><CalendarDays /> {t("Plan next week", "تخطيط الأسبوع القادم")}</button></div>
    </section>
    <div className="review-period panel">
      <div className="review-period-controls">
        <button type="button" className="icon-button" aria-label={t("Previous review week", "مراجعة الأسبوع السابق")} onClick={() => setSelectedWeek(addDays(week, -7))}><ChevronLeft /></button>
        <button type="button" className="icon-button" aria-label={t("Next review week", "مراجعة الأسبوع التالي")} disabled={week >= currentWeek}
          onClick={() => setSelectedWeek(addDays(week, 7))}><ChevronRight /></button>
      </div>
      <h2 aria-live="polite">{range}</h2>
      <button type="button" className="button quiet" disabled={week === currentWeek} onClick={() => setSelectedWeek(null)}>{t("This week", "هذا الأسبوع")}</button>
    </div>
    {!result ? <p className="loading" role="status">{t("Loading weekly review…", "جارٍ تحميل المراجعة الأسبوعية…")}</p> : result.error
      ? <div className="load-error panel" role="alert"><p>{t(result.error, "تعذّر تحميل مراجعة هذا الأسبوع.")}</p>
        <button type="button" className="button secondary" onClick={() => setAttempt(value => value + 1)}>{t("Try again", "المحاولة مجددًا")}</button></div>
      : report && <div className="weekly-review-grid">
        <ProWeeklyInsights report={report} week={week} today={today} zone={zone} />
        <section className="panel review-completed">
          <header className="panel-heading"><h2><CircleCheck /> {t("Tasks finished", "المهام المكتملة")}</h2><span className="count">{number.format(report.completed.length)}</span></header>
          {report.completed.length ? <ul>{report.completed.map(task => <li className="review-line" key={task.id}>
            <strong>{task.title}</strong><time dateTime={task.completed_at}>{formatDate(dateKey(task.completed_at, zone), { weekday: "short", month: "short", day: "numeric" }, locale)}</time>
          </li>)}</ul> : <p className="panel-message">{t("No tasks finished this week.", "لم تُنجز أي مهام هذا الأسبوع.")}</p>}
        </section>
        <section className="panel">
          <header className="panel-heading"><h2><Target /> {t("Goal progress", "تقدّم الأهداف")}</h2></header>
          {report.goals.length ? <ul>{report.goals.map(goal => <li className="review-line" key={goal.id}>
            <div><strong>{goal.title}</strong><small>{t(`Now ${number.format(goal.current)} of ${number.format(goal.target)} ${goal.unit}`, `حاليًا ${number.format(goal.current)} من ${number.format(goal.target)} ${goal.unit}`)}</small></div>
            <span className={`chip ${goal.change > 0 ? "achieved" : goal.change < 0 ? "overdue" : ""}`}>
              {goal.change ? `${goal.change > 0 ? "+" : ""}${number.format(goal.change)} ${goal.unit}` : t("No change", "لا تغيير")}
            </span>
          </li>)}</ul> : <p className="panel-message">{t("Add a goal to see its progress here.", "أضف هدفًا لمتابعة تقدّمه هنا.")}</p>}
        </section>
        <section className="panel">
          <header className="panel-heading"><h2><CalendarArrowDown /> {t("Tasks postponed", "المهام المؤجّلة")}</h2></header>
          {report.postponed.length ? <ul>{report.postponed.map(task => <li className="review-line" key={task.id}>
            <strong>{task.title}</strong><span className="chip soon">{t(`Moved ${number.format(task.count)} ${task.count === 1 ? "time" : "times"}`, task.count === 1 ? "أُجّلت مرة واحدة" : task.count === 2 ? "أُجّلت مرتين" : `أُجّلت ${number.format(task.count)} ${task.count <= 10 ? "مرات" : "مرة"}`)}</span>
          </li>)}</ul> : <p className="panel-message">{t("No task postponements recorded this week.", "لم تُسجّل أي تأجيلات للمهام هذا الأسبوع.")}</p>}
        </section>
      </div>}
  </>;
}
