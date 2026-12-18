"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Clock3, Crown, Flame, Lightbulb, RotateCcw } from "lucide-react";
import { useLanguage } from "./language";
import { useProAccess } from "./use-pro-access";
import { rpc } from "@/lib/supabase";
import type { HabitsOverview } from "@/lib/habits";
import { addDays } from "@/lib/model";
import { summarizeWeeklyInsights } from "@/lib/pro-planning.js";
import { ProFourWeekTrend } from "./pro-four-week-trend";
import "./pro-planning.css";

type Report = {
  completed: { id: string }[];
  goals: { id: string }[];
  postponed: { id: string; title: string; count: number }[];
};
type FocusTotal = { task_id: string | null; task_title: string | null; focused_seconds: number };
type Insight = ReturnType<typeof summarizeWeeklyInsights>;

export function ProWeeklyInsights({ report, week, today, zone }: { report: Report; week: string; today: string; zone: string }) {
  const { t, locale } = useLanguage();
  const pro = useProAccess();
  const [period, setPeriod] = useState<"week" | "month">("week");
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState<{ key: string; insight?: Insight; error?: boolean } | null>(null);
  const key = `${week}|${today}|${zone}|${attempt}`;

  useEffect(() => {
    if (!pro.status?.is_pro) return;
    let active = true;
    const to = addDays(week, 6);
    Promise.all([
      rpc<FocusTotal[]>("focus_task_totals", { p_from: week, p_to: to, p_timezone: zone }),
      rpc<HabitsOverview>("habits_overview", { p_archived: false }),
      rpc<HabitsOverview>("habits_overview", { p_archived: true }),
    ]).then(([focus, current, archived]) => {
      if (active) setSaved({ key, insight: summarizeWeeklyInsights(report, focus, [...current.habits, ...archived.habits], week, today) });
    }, () => { if (active) setSaved({ key, error: true }); });
    return () => { active = false; };
  }, [pro.status?.is_pro, report, week, today, zone, key]);

  const insight = saved?.key === key ? saved.insight : null;
  const error = saved?.key === key && saved.error;
  const number = new Intl.NumberFormat(locale);
  const suggestion = insight?.action === "postponed"
    ? t(`Break “${insight.actionTask}” into a smaller step and choose a lighter day next week.`, `قسّم «${insight.actionTask}» إلى خطوة أصغر واختر لها يومًا أخف الأسبوع القادم.`)
    : insight?.action === "habits"
      ? t("Pick one habit and plan it for three realistic days next week.", "اختر عادة واحدة وخطط لها في ثلاثة أيام مناسبة الأسبوع القادم.")
      : insight?.action === "focus"
        ? t("Reserve one 25-minute focus session for your main task next week.", "خصّص جلسة تركيز واحدة مدتها ٢٥ دقيقة لمهمتك الأهم الأسبوع القادم.")
        : insight?.action === "start"
          ? t("Begin with one task and a short focus session next week.", "ابدأ بمهمة واحدة وجلسة تركيز قصيرة الأسبوع القادم.")
          : t("Keep one focus session and your planned habits on next week’s calendar.", "ثبّت جلسة تركيز وعاداتك المخطط لها في تقويم الأسبوع القادم.");

  return <section className="panel pro-weekly-insights" aria-label={t("Pro weekly insights", "رؤى Pro الأسبوعية")}>
    <div className="panel-heading"><h2><Crown aria-hidden="true" /> {t("Pro weekly insights", "رؤى Pro الأسبوعية")}</h2></div>
    {pro.status?.is_pro && <div className="pro-insight-period" role="group" aria-label={t("Insight period", "فترة الرؤى")}>
      <button type="button" className="button quiet" aria-pressed={period === "week"} onClick={() => setPeriod("week")}>{t("This week", "هذا الأسبوع")}</button>
      <button type="button" className="button quiet" aria-pressed={period === "month"} onClick={() => setPeriod("month")}>{t("Last 4 weeks", "آخر ٤ أسابيع")}</button>
    </div>}
    {pro.loading && !pro.status ? <p className="panel-message" role="status">{t("Checking your plan…", "جارٍ التحقق من خطتك…")}</p>
      : pro.error ? <div className="panel-message"><p>{t("Could not check your Pro access.", "تعذّر التحقق من اشتراك Pro.")}</p><button type="button" className="button quiet" onClick={() => void pro.refresh()}>{t("Try again", "حاول مجددًا")}</button></div>
        : !pro.status?.is_pro ? <div className="panel-message"><p>{t("Pro turns your tasks, habits, and focus time into a short weekly snapshot and one next step.", "يحوّل Pro مهامك وعاداتك ووقت تركيزك إلى ملخص أسبوعي قصير وخطوة تالية واحدة.")}</p><Link className="button quiet" href="/settings">{t("See Pro plan", "عرض خطة Pro")}</Link></div>
          : period === "month" ? <ProFourWeekTrend report={report} week={week} today={today} zone={zone} />
            : error ? <div className="panel-message"><p role="alert">{t("Could not load your weekly insights.", "تعذّر تحميل رؤاك الأسبوعية.")}</p><button type="button" className="button quiet" onClick={() => setAttempt(value => value + 1)}><RotateCcw size={16} aria-hidden="true" /> {t("Try again", "حاول مجددًا")}</button></div>
            : !insight ? <p className="panel-message" role="status">{t("Calculating your insights…", "جارٍ حساب رؤاك…")}</p>
              : <>
                <div className="pro-insight-metrics">
                  <div><strong>{number.format(insight.completed)}</strong><span>{t("tasks finished", "مهام مكتملة")}</span></div>
                  <div><strong>{number.format(insight.focusMinutes)}</strong><span>{t("focus minutes", "دقائق تركيز")}</span></div>
                  <div><strong>{number.format(insight.postponements)}</strong><span>{t("task moves", "مرات تأجيل")}</span></div>
                  <div><strong>{number.format(insight.habitCompleted)} / {number.format(insight.habitScheduled)}</strong><span>{t("planned habit days completed", "أيام العادات المخططة والمكتملة")}</span></div>
                </div>
                {insight.topFocusTask && <p className="pro-insight-focus"><Clock3 size={17} aria-hidden="true" /> {t("Most focus time:", "أكثر وقت تركيز:")} <strong dir="auto">{insight.topFocusTask}</strong></p>}
                <p className="pro-insight-next"><Lightbulb size={19} aria-hidden="true" /><span><strong>{t("One step for next week", "خطوة واحدة للأسبوع القادم")}</strong>{suggestion}</span></p>
                <p className="pro-insight-footnote"><Flame size={14} aria-hidden="true" /> {t("Based on saved activity. Habit history covers the most recent 28 days; older weeks may show 0 habit days.", "حسب النشاط المحفوظ. يشمل سجل العادات آخر ٢٨ يومًا؛ قد تظهر الأسابيع الأقدم دون أيام عادات.")}</p>
              </>}
  </section>;
}
