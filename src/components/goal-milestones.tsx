"use client";

import { useEffect, useState } from "react";
import { CalendarCheck2, Crown, TriangleAlert } from "lucide-react";
import type { Goal } from "@/lib/model";
import { formatDate } from "@/lib/model";
import { buildGoalMilestones } from "@/lib/pro-progress.js";
import { rpc } from "@/lib/supabase";
import { useLanguage } from "./language";
import { useProAccess } from "./use-pro-access";
import "./pro-planning.css";

type Anchor = { goal_id: string; started_on: string; start_value: number };

export function useGoalMilestones(goals: Goal[]) {
  const pro = useProAccess();
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState<{ key: string; anchors?: Anchor[]; error?: boolean } | null>(null);
  const key = `${goals.map(goal => `${goal.id}:${goal.target}:${goal.current}:${goal.target_date}`).join("|")}|${attempt}`;

  useEffect(() => {
    if (!pro.status?.is_pro || !goals.length) return;
    let active = true;
    rpc<Anchor[]>("goal_milestone_state").then(
      anchors => { if (active) setSaved({ key, anchors }); },
      () => { if (active) setSaved({ key, error: true }); },
    );
    return () => { active = false; };
  }, [pro.status?.is_pro, key, goals.length]);

  return {
    isPro: !!pro.status?.is_pro,
    anchors: saved?.key === key ? new Map(saved.anchors?.map(anchor => [anchor.goal_id, anchor])) : null,
    error: saved?.key === key && !!saved.error,
    retry: () => setAttempt(value => value + 1),
  };
}

export function GoalMilestoneDetails({ goal, anchor, today }: { goal: Goal; anchor: Anchor; today: string }) {
  const { t, locale } = useLanguage();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const start = anchor.started_on.slice(0, 10);
  const plan = buildGoalMilestones({ ...goal, milestone_started_on: start, milestone_start_value: Number(anchor.start_value) }, today);
  if (!plan) return null;
  const status = plan.status === "achieved" ? t("Target reached", "تحقق الهدف")
    : plan.status === "overdue" ? t("Target date passed", "انتهى موعد الهدف")
      : plan.status === "behind" ? t("Behind planned pace", "التقدّم خلف المسار المخطط")
        : t("On track", "تقدّم مناسب");
  return <section className="goal-milestones" aria-label={t(`Weekly checkpoints for ${goal.title}`, `المراحل الأسبوعية لهدف ${goal.title}`)}>
    <div className="goal-milestone-heading"><strong><Crown size={15} aria-hidden="true" /> {t("Weekly checkpoints", "مراحل أسبوعية")}</strong><span className={`goal-milestone-status ${plan.status}`}>
      {plan.status === "behind" || plan.status === "overdue" ? <TriangleAlert size={14} aria-hidden="true" /> : <CalendarCheck2 size={14} aria-hidden="true" />}{status}
    </span></div>
    {plan.status === "behind" && <p className="goal-milestone-warning">{t(
      `Planned progress by today: ${number.format(plan.expectedToday)} ${goal.unit}. Your goal shows ${number.format(goal.current)}.`,
      `التقدم المخطط حتى اليوم: ${number.format(plan.expectedToday)} ${goal.unit}. تقدّمك الحالي ${number.format(goal.current)}.`,
    )}</p>}
    {plan.status === "overdue" && <p className="goal-milestone-warning">{t("Update the target date to start a fresh weekly path.", "حدّث موعد الهدف ليبدأ مسار أسبوعي جديد.")}</p>}
    {plan.status === "achieved" ? <p className="goal-milestone-copy">{t("You reached this goal.", "وصلت إلى هذا الهدف.")}</p> : plan.status !== "overdue" && <>
      <p className="goal-milestone-copy"><strong>{t("Needed each week", "المطلوب كل أسبوع")}</strong> {number.format(plan.neededPerWeek)} {goal.unit}</p>
      <ol className="goal-milestone-list">{plan.checkpoints.map(checkpoint => <li key={checkpoint.day}>
        <time dateTime={checkpoint.day}>{formatDate(checkpoint.day, { month: "short", day: "numeric" }, locale)}</time>
        <strong>{number.format(checkpoint.target)} {goal.unit}</strong>
      </li>)}</ol>
    </>}
    <small>{t("Targets assume steady progress from the saved start; adjust your goal if your plan changes.", "تفترض المراحل تقدّمًا منتظمًا من نقطة البداية المحفوظة؛ عدّل الهدف إذا تغيّرت خطتك.")}</small>
  </section>;
}
