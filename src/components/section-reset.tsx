"use client";

import { useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { rpc } from "@/lib/supabase";
import { useLanguage } from "./language";
import { Dialog } from "./primitives";

const copy = {
  tasks: {
    action: ["Reset all tasks", "حذف كل المهام"],
    title: ["Reset all tasks?", "هل تريد حذف كل المهام؟"],
    detail: ["Remove your tasks from Home and Calendar across all dates, including completed and repeating tasks. Earned points and credited goal progress stay.", "تُحذف مهامك من الرئيسية والتقويم في كل التواريخ، بما فيها المهام المكتملة والمتكررة. تبقى النقاط المكتسبة ومساهمات الأهداف المسجّلة."],
    done: ["Tasks reset.", "تم حذف كل المهام."],
  },
  calendar: {
    action: ["Clear calendar", "إفراغ التقويم"],
    title: ["Clear calendar?", "هل تريد إفراغ التقويم؟"],
    detail: ["Remove every task and event across all dates, including repeating items. Your Home task list will also be cleared.", "تُحذف جميع المهام والأحداث في كل التواريخ، بما فيها المتكررة. ستُفرَغ قائمة المهام في الرئيسية أيضًا."],
    done: ["Calendar cleared.", "تم إفراغ التقويم."],
  },
  goals: {
    action: ["Reset all goals", "حذف كل الأهداف"],
    title: ["Reset all goals?", "هل تريد حذف كل الأهداف؟"],
    detail: ["Permanently delete your goals and their progress. Tasks linked to the goals stay in your planner.", "تُحذف أهدافك وتقدّمها نهائيًا. تبقى المهام المرتبطة بها في مخططك."],
    done: ["Goals reset.", "تم حذف كل الأهداف."],
  },
  routines: {
    action: ["Reset all routines", "حذف كل الروتينات"],
    title: ["Reset all routines?", "هل تريد حذف كل الروتينات؟"],
    detail: ["Permanently delete all active and archived routine templates. Tasks already added to your planner stay there.", "تُحذف جميع قوالب الروتين النشطة والمؤرشفة نهائيًا. تبقى المهام التي أضفتها إلى مخططك."],
    done: ["Routine templates reset.", "تم حذف كل قوالب الروتين."],
  },
  habits: {
    action: ["Reset all habits", "حذف كل العادات"],
    title: ["Reset all habits?", "هل تريد حذف كل العادات؟"],
    detail: ["Permanently delete your active and archived habits, including progress history and streaks.", "تُحذف عاداتك النشطة والمؤرشفة نهائيًا، بما فيها سجل التقدّم وسلاسل المواظبة."],
    done: ["Habits reset.", "تم حذف كل العادات."],
  },
  focus: {
    action: ["Clear focus history", "مسح سجل التركيز"],
    title: ["Clear focus history?", "هل تريد مسح سجل التركيز؟"],
    detail: ["End any active focus session and permanently clear your session history and focus totals.", "تُنهى أي جلسة تركيز جارية، ويُحذف سجل جلساتك وإجمالي وقت التركيز نهائيًا."],
    done: ["Focus history cleared.", "تم مسح سجل التركيز."],
  },
  chats: {
    action: ["Delete all chats", "حذف كل المحادثات"],
    title: ["Delete all chats?", "هل تريد حذف كل المحادثات؟"],
    detail: ["Permanently delete all saved chats and their messages, including pinned chats. Tasks you saved from a chat stay in your planner.", "تُحذف كل المحادثات المحفوظة ورسائلها نهائيًا، بما فيها المثبّتة. تبقى المهام التي حفظتها من المحادثات في مخططك."],
    done: ["Saved chats deleted.", "تم حذف المحادثات المحفوظة."],
  },
  review: {
    action: ["Clear review history", "مسح سجل المراجعة"],
    title: ["Clear review history?", "هل تريد مسح سجل المراجعة؟"],
    detail: ["Start Weekly Review fresh from now. Past activity will be hidden from your reviews, and your tasks and goals stay in the planner.", "ابدأ المراجعة الأسبوعية من الآن. لن يظهر النشاط السابق في المراجعات، وتبقى مهامك وأهدافك في المخطط."],
    done: ["Weekly Review reset.", "تم مسح سجل المراجعة الأسبوعية."],
  },
} as const;

export type ResetSection = keyof typeof copy;

export function SectionReset({ section, userId, disabled = false, onReset }: {
  section: ResetSection; userId: string; disabled?: boolean; onReset: (section: ResetSection, message: string) => void;
}) {
  const { t } = useLanguage();
  const [request, setRequest] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const submitting = useRef(false);
  const text = copy[section];

  function close() {
    setRequest(null);
    setFailed(false);
  }

  async function reset() {
    if (!request || disabled || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await rpc<void>("reset_section", { p_section: section, p_request: request, p_expected_user: userId });
      close();
      onReset(section, t(text.done[0], text.done[1]));
    } catch {
      setFailed(true);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const action = t(text.action[0], text.action[1]);
  return <>
    <button type="button" className="button danger-quiet section-reset-button" disabled={disabled} onClick={() => setRequest(crypto.randomUUID())}>
      <Trash2 aria-hidden="true" />{action}
    </button>
    {request && <Dialog title={t(text.title[0], text.title[1])} onClose={close} dismissible={!busy}>
      <div className="form">
        <p>{t(text.detail[0], text.detail[1])}</p>
        {failed && <p className="form-error" role="alert">{t("Couldn’t confirm the reset. Retry to check.", "تعذّر تأكيد العملية. أعد المحاولة للتحقّق.")}</p>}
        <div className="form-actions">
          <button type="button" className="button secondary" autoFocus disabled={busy} onClick={close}>{t("Cancel", "إلغاء")}</button>
          <button type="button" className="button danger" disabled={busy || disabled} onClick={() => void reset()}>
            {busy ? t("Resetting…", "جارٍ التنفيذ…") : failed ? t("Retry reset", "أعد المحاولة") : action}
          </button>
        </div>
      </div>
    </Dialog>}
  </>;
}
