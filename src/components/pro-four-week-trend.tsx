"use client";

import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { addDays, formatDate } from "@/lib/model";
import { summarizeFourWeekTrend } from "@/lib/pro-progress.js";
import { rpc } from "@/lib/supabase";
import type { HabitsOverview } from "@/lib/habits";
import { useLanguage } from "./language";

type Review = { completed: { id: string }[] };
type FocusTotal = { focused_seconds: number };
type Trend = ReturnType<typeof summarizeFourWeekTrend>;

export function ProFourWeekTrend({ report, week, today, zone }: { report: Review; week: string; today: string; zone: string }) {
  const { t, locale } = useLanguage();
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState<{ key: string; trend?: Trend; error?: boolean } | null>(null);
  const key = `${week}|${today}|${zone}|${attempt}`;

  useEffect(() => {
    let active = true;
    const weeks = [-21, -14, -7, 0].map(days => addDays(week, days));
    Promise.all([
      Promise.all(weeks.slice(0, 3).map(day => rpc<Review>("weekly_review", { p_week: day, p_timezone: zone }))),
      Promise.all(weeks.map(day => rpc<FocusTotal[]>("focus_task_totals", { p_from: day, p_to: addDays(day, 6), p_timezone: zone }))),
      rpc<HabitsOverview>("habits_overview", { p_archived: false }),
      rpc<HabitsOverview>("habits_overview", { p_archived: true }),
    ]).then(([past, focus, current, archived]) => {
      if (!active) return;
      const data = weeks.map((day, index) => ({ week: day,
        completed: index === 3 ? report.completed : past[index].completed,
        focusTotals: focus[index],
      }));
      setSaved({ key, trend: summarizeFourWeekTrend(data, [...current.habits, ...archived.habits], today) });
    }, () => { if (active) setSaved({ key, error: true }); });
    return () => { active = false; };
  }, [key, week, today, zone, report]);

  const trend = saved?.key === key ? saved.trend : null;
  const error = saved?.key === key && saved.error;
  const number = new Intl.NumberFormat(locale);
  const maxTasks = Math.max(1, ...trend?.weeks.map(row => row.completed) ?? [1]);
  const maxFocus = Math.max(1, ...trend?.weeks.map(row => row.focusMinutes) ?? [1]);

  if (error) return <div className="panel-message" role="alert"><p>{t("Could not load the four-week trend.", "تعذّر تحميل تحليل الأسابيع الأربعة.")}</p><button type="button" className="button quiet" onClick={() => setAttempt(value => value + 1)}><RotateCcw size={16} aria-hidden="true" /> {t("Try again", "حاول مجددًا")}</button></div>;
  if (!trend) return <p className="panel-message" role="status">{t("Loading four-week trend…", "جارٍ تحميل تحليل الأسابيع الأربعة…")}</p>;
  return <div className="pro-four-week-trend">
    <h3>{t("4-week totals", "مجموع ٤ أسابيع")}</h3>
    <div className="pro-insight-metrics">
      <div><strong>{number.format(trend.totals.completed)}</strong><span>{t("tasks finished", "مهام مكتملة")}</span></div>
      <div><strong>{number.format(trend.totals.focusMinutes)}</strong><span>{t("focus minutes", "دقائق تركيز")}</span></div>
      <div><strong>{number.format(trend.totals.habitCompleted)} / {number.format(trend.totals.habitScheduled)}</strong><span>{t("planned habit days completed", "أيام العادات المخططة والمكتملة")}</span></div>
    </div>
    <div className="pro-trend-weeks">{trend.weeks.map((row, index) => <section className="pro-trend-week" key={row.week} aria-label={t(`Week of ${formatDate(row.week, { month: "short", day: "numeric" }, locale)}`, `أسبوع ${formatDate(row.week, { month: "short", day: "numeric" }, locale)}`)}>
      <h4><time dateTime={row.week}>{formatDate(row.week, { month: "short", day: "numeric" }, locale)}</time>{index === 3 && <span>{t("Current", "الحالي")}</span>}</h4>
      <p>{t(`${number.format(row.completed)} tasks finished`, `${number.format(row.completed)} مهام مكتملة`)}</p>
      <div className="pro-trend-track" aria-hidden="true"><span style={{ width: `${row.completed / maxTasks * 100}%` }} /></div>
      <p>{t(`${number.format(row.focusMinutes)} focus min`, `${number.format(row.focusMinutes)} دقيقة تركيز`)}</p>
      <div className="pro-trend-track focus" aria-hidden="true"><span style={{ width: `${row.focusMinutes / maxFocus * 100}%` }} /></div>
      <p>{t(`Habits ${number.format(row.habitCompleted)} / ${number.format(row.habitScheduled)}`, `العادات ${number.format(row.habitCompleted)} / ${number.format(row.habitScheduled)}`)}</p>
    </section>)}</div>
    <p className="pro-insight-footnote">{t("The current week is still in progress. Habit history covers the most recent 28 days.", "الأسبوع الحالي لم يكتمل بعد. يشمل سجل العادات آخر ٢٨ يومًا.")}</p>
  </div>;
}
