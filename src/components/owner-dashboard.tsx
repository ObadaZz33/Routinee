"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BarChart3, RefreshCw } from "lucide-react";
import { errorText, rpc } from "@/lib/supabase";
import { useLanguage } from "./language";
import "./owner-dashboard.css";

type Dashboard = {
  verified_members: number; active_pro: number; expiring_7_days: number;
  codes: { created: number; used: number; unused: number; revoked: number };
  expiring: { display_name: string; pro_until: string }[];
};

export function OwnerDashboard() {
  const { t, locale, translate } = useLanguage();
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    setLoading(true); setError("");
    try {
      const next = await rpc<Dashboard>("owner_dashboard");
      if (current === sequence.current) setData(next);
    } catch (failure) { if (current === sequence.current) setError(errorText(failure)); }
    finally { if (current === sequence.current) setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); return () => { sequence.current++; }; }, [refresh]);
  const number = new Intl.NumberFormat(locale);
  const dates = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" });

  return <section className="panel owner-dashboard" aria-label={t("Owner statistics", "إحصاءات المالك")} aria-busy={loading}>
    <div className="panel-heading"><h2><BarChart3 aria-hidden="true" /> {t("Owner statistics", "إحصاءات المالك")}</h2>
      <button type="button" className="button quiet" disabled={loading} onClick={() => { void refresh(); }}><RefreshCw size={17} aria-hidden="true" /> {t("Refresh statistics", "تحديث الإحصاءات")}</button>
    </div>
    {error && <p className="form-error owner-stat-error" role="alert">{t("Statistics could not be loaded.", "تعذر تحميل الإحصاءات.")} {translate(error)}</p>}
    {!data ? !error && <p className="panel-message" role="status">{t("Loading statistics…", "جارٍ تحميل الإحصاءات…")}</p> : <>
      <dl className="owner-stat-grid">
        {[[t("Verified members", "الأعضاء المؤكدون"), data.verified_members], [t("Active Pro members", "أعضاء برو النشطون"), data.active_pro], [t("Expiring within 7 days", "تنتهي خلال ٧ أيام"), data.expiring_7_days]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{number.format(Number(value))}</dd></div>)}
      </dl>
      <p className="owner-stat-caption">{t("Member counts exclude owner accounts.", "تُحسب حسابات الأعضاء دون حساب المالك.")}</p>
      <div className="owner-stat-details">
        <section aria-label={t("Subscriptions expiring soon", "اشتراكات تنتهي قريباً")}>
          <h3>{t("Subscriptions expiring soon", "اشتراكات تنتهي قريباً")}</h3>
          {data.expiring.length ? <ul className="owner-stat-list">{data.expiring.map((member, index) => <li key={`${member.display_name}-${member.pro_until}-${index}`}><bdi>{member.display_name}</bdi><time dateTime={member.pro_until}>{dates.format(new Date(member.pro_until))}</time></li>)}</ul>
            : <p className="field-hint">{t("No subscriptions expire in the next seven days.", "لا توجد اشتراكات تنتهي خلال الأيام السبعة القادمة.")}</p>}
        </section>
      </div>
      <dl className="owner-code-summary" aria-label={t("Access code statistics", "إحصاءات رموز التفعيل")}>
        {[[t("Created codes", "الرموز المنشأة"), data.codes.created], [t("Used", "المستخدمة"), data.codes.used], [t("Unused", "غير المستخدمة"), data.codes.unused], [t("Revoked", "الملغاة"), data.codes.revoked]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{number.format(Number(value))}</dd></div>)}
      </dl>
    </>}
  </section>;
}
