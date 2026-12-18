"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Copy, Crown, KeyRound, LockKeyhole, Plus, RefreshCw } from "lucide-react";
import { errorText } from "@/lib/supabase";
import { generateProCodes, loadProCodes, loadProStatus, redeemProCode, revokeProCode, type GeneratedProCode, type ProCode, type ProStatus } from "@/lib/pro";
import { Empty } from "./primitives";
import { useLanguage } from "./language";
import { OwnerDashboard } from "./owner-dashboard";
import "./pro.css";

type Notice = (message: string, error?: boolean) => void;

function dateLabel(value: string, locale: string, unknown: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? unknown : date.toLocaleDateString(locale, {
    year: "numeric", month: "short", day: "numeric",
  });
}

function proUntilLabel(value: string, locale: string, unknown: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? unknown : date.toLocaleString(locale, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

function useProStatus() {
  const [catalog, setCatalog] = useState<ProStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    setError("");
    try {
      const next = await loadProStatus();
      if (current === request.current) setCatalog(next);
    } catch (failure) {
      if (current === request.current) setError(errorText(failure));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => { request.current++; };
  }, [refresh]);

  useEffect(() => {
    if (!catalog?.is_pro || catalog.is_owner || !catalog.pro_until) return;
    const remaining = new Date(catalog.pro_until).getTime() - Date.now();
    if (!Number.isFinite(remaining)) return;
    const timer = window.setTimeout(() => { void refresh(); }, Math.max(1000, Math.min(remaining + 1000, 2_147_483_647)));
    return () => window.clearTimeout(timer);
  }, [catalog, refresh]);

  return { catalog, loading, error, refresh };
}

function PlanBadge({ catalog }: { catalog: ProStatus }) {
  const { t } = useLanguage();
  return <span className={`pro-plan-badge${catalog.is_pro ? " is-pro" : ""}`}>
    {catalog.is_pro && <Crown aria-hidden="true" />}{catalog.is_pro ? "Pro" : t("Free", "مجانية")}
  </span>;
}

function PlanDetail({ catalog }: { catalog: ProStatus }) {
  const { t, locale } = useLanguage();
  if (catalog.is_owner) return <p>{t("Your owner account includes Pro access.", "يتضمن حسابك بصفتك المالك مزايا Pro.")}</p>;
  if (catalog.is_pro && catalog.pro_until) return <p>{t("Pro until ", "اشتراك Pro ساري حتى ")}<time dateTime={catalog.pro_until}>{proUntilLabel(catalog.pro_until, locale, t("Check your plan again", "تحقق من خطتك مجددًا"))}</time>{t(". Each new code adds seven days.", ". يضيف كل رمز جديد سبعة أيام.")}</p>;
  return <p>{t("Redeem a Pro code for 10 AI coach questions each day.", "فعّل رمز Pro للحصول على ١٠ أسئلة يومياً للمدرّب الذكي.")}</p>;
}

function CatalogError({ message, retry }: { message: string; retry: () => void }) {
  const { t, translate } = useLanguage();
  return <div className="panel-message">
    <p className="form-error" role="alert">{translate(message)}</p>
    <button type="button" className="button quiet" onClick={retry}><RefreshCw aria-hidden="true" /> {t("Try again", "حاول مجددًا")}</button>
  </div>;
}

export function ProManagementPage({ notice }: { notice: Notice }) {
  const { t } = useLanguage();
  const { catalog, loading, error, refresh } = useProStatus();
  return <div className="pro-page">
    <div className="page-heading">
      <div><h1>{t("Pro management", "إدارة Pro")}</h1><p>{t("Manage your plan and Pro access codes.", "أدر خطتك ورموز الوصول إلى Pro.")}</p></div>
    </div>
    {error ? <section className="panel"><CatalogError message={error} retry={() => { void refresh(); }} /></section>
      : !catalog ? <p className="panel-message" role="status">{t("Loading Pro management…", "جارٍ تحميل إدارة Pro…")}</p>
        : !catalog.is_owner ? <section className="panel"><Empty icon={LockKeyhole} title={t("Owner access required", "متاح للمالك فقط")}
          detail={t("Only the Routinee owner can manage Pro access codes.", "يمكن لمالك Routinee فقط إدارة رموز الوصول إلى Pro.")} /></section>
          : <>
            <section className="panel pro-plan" aria-label={t("Your plan", "خطتك")} aria-busy={loading}>
              <div className="pro-plan-copy">
                <div className="pro-plan-title"><h2>{t("Your plan", "خطتك")}</h2><PlanBadge catalog={catalog} /></div>
                <PlanDetail catalog={catalog} />
              </div>
            </section>
            <OwnerDashboard />
            <OwnerCodes notice={notice} />
          </>}
  </div>;
}

export function ProPlanPanel() {
  const { t } = useLanguage();
  const { catalog, loading, error, refresh } = useProStatus();
  return <section className="panel settings-panel pro-panel" aria-label={t("Pro plan", "خطة Pro")} aria-busy={loading}>
    <div className="panel-heading"><h2><Crown aria-hidden="true" /> {t("Pro plan", "خطة Pro")}</h2></div>
    {error ? <CatalogError message={error} retry={() => { void refresh(); }} />
      : !catalog ? <p className="panel-message" role="status">{t("Loading your plan…", "جارٍ تحميل خطتك…")}</p>
        : <>
          <div className="pro-plan-copy">
            <div className="pro-plan-title"><strong>{t("Current plan", "الخطة الحالية")}</strong><PlanBadge catalog={catalog} /></div>
            <PlanDetail catalog={catalog} />
          </div>
          {!catalog.is_owner && <RedeemForm onRedeemed={refresh} />}
          {catalog.is_owner && <Link className="button secondary" href="/pro"><KeyRound aria-hidden="true" /> {t("Manage Pro", "إدارة Pro")}</Link>}
          {loading && <p className="panel-message" role="status">{t("Refreshing your plan…", "جارٍ تحديث خطتك…")}</p>}
        </>}
  </section>;
}

function RedeemForm({ onRedeemed, autoFocus = false }: { onRedeemed: () => Promise<void>; autoFocus?: boolean }) {
  const { t, locale, translate } = useLanguage();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [activeUntil, setActiveUntil] = useState<string | null>(null);
  const hint = useId();

  async function redeem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!code.trim()) { setError("Enter your Pro code."); return; }
    setBusy(true); setError(""); setNote(""); setActiveUntil(null);
    try {
      const result = await redeemProCode(code);
      if (!result.ok) { setError(result.message || "This code could not be redeemed. Check it and try again."); return; }
      setCode("");
      const active = result.pro_until && Date.parse(result.pro_until) > Date.now();
      setActiveUntil(active ? result.pro_until! : null);
      setNote(active ? "" : result.message || "This code has already been applied.");
      await onRedeemed();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  return <form className="pro-redeem" onSubmit={redeem} aria-label={t("Redeem Pro code", "تفعيل رمز Pro")}>
    <p id={hint}>{t("Each code works once and adds seven days of Pro. If Pro is already active, your time extends by seven days.", "يُستخدم كل رمز مرة واحدة ويضيف سبعة أيام من Pro. إذا كان اشتراكك ساريًا، تُضاف سبعة أيام إلى مدته.")}</p>
    <label>{t("Pro code", "رمز Pro")}<input name="pro_code" dir="ltr" value={code} onChange={(event) => setCode(event.target.value)} autoFocus={autoFocus}
      autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={100} required aria-describedby={hint} placeholder="RTN-…" /></label>
    {error && <p className="form-error" role="alert">{translate(error)}</p>}
    {activeUntil && <p className="form-note" role="status">{t("Pro is active until ", "اشتراك Pro ساري حتى ")}{proUntilLabel(activeUntil, locale, t("Check your plan again", "تحقق من خطتك مجددًا"))}.</p>}
    {note && <p className="form-note" role="status">{translate(note)}</p>}
    <div className="form-actions"><button className="button primary" disabled={busy}><KeyRound aria-hidden="true" />{busy ? t("Redeeming…", "جارٍ التفعيل…") : t("Redeem code", "تفعيل رمز")}</button></div>
  </form>;
}

function OwnerCodes({ notice }: { notice: Notice }) {
  const { t, locale, translate } = useLanguage();
  const [codes, setCodes] = useState<ProCode[] | null>(null);
  const [generated, setGenerated] = useState<GeneratedProCode[]>([]);
  const [count, setCount] = useState("1");
  const [label, setLabel] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [copyNote, setCopyNote] = useState("");
  const request = useRef(0);
  const heading = useId();

  const refresh = useCallback(async () => {
    const current = ++request.current;
    setLoading(true); setListError("");
    try {
      const rows = await loadProCodes();
      if (current === request.current) setCodes(rows ?? []);
    } catch (failure) {
      if (current === request.current) setListError(errorText(failure));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); return () => { request.current++; }; }, [refresh]);

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || generated.length) return;
    const amount = Number(count);
    if (!Number.isInteger(amount) || amount < 1 || amount > 50) { setError("Choose between 1 and 50 codes."); return; }
    setBusy(true); setError(""); setCopyNote("");
    try {
      const next = await generateProCodes(amount, label);
      setGenerated(next);
      notice("Codes generated. Copy them now; full codes are only shown here.");
      await refresh();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  async function copy(value: string, all = false) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyNote(all ? "All codes copied." : "Code copied.");
      notice(all ? "All codes copied." : "Code copied.");
    } catch { setCopyNote("Copy is unavailable in this browser. Select the code text and copy it manually."); }
  }

  async function revoke(id: string) {
    if (revoking) return;
    setRevoking(id); setListError("");
    try {
      await revokeProCode(id);
      notice("Code revoked.");
      await refresh();
    } catch (failure) { setListError(errorText(failure)); }
    finally { setRevoking(null); }
  }

  return <section className="panel pro-codes" aria-labelledby={heading}>
    <div className="panel-heading"><h2 id={heading}><KeyRound aria-hidden="true" /> {t("Pro codes", "رموز Pro")}</h2></div>
    <form className="form pro-code-form" onSubmit={generate}>
      <p className="pro-codes-intro">{t("Give someone seven days of Pro with a single-use code. Each additional code extends an active plan by seven days.", "امنح شخصًا سبعة أيام من Pro برمز يُستخدم مرة واحدة. يمدد كل رمز إضافي الاشتراك الساري سبعة أيام.")}</p>
      <div className="pro-code-form-fields">
        <label>{t("Number of codes", "عدد الرموز")}<input type="number" min={1} max={50} step={1} required value={count} onChange={(event) => setCount(event.target.value)} /></label>
        <label>{t("Label (optional)", "تسمية (اختيارية)")}<input dir="auto" maxLength={120} value={label} onChange={(event) => setLabel(event.target.value)} placeholder={t("For your own reference", "لتتذكر الغرض من الرمز")} /></label>
      </div>
      {error && <p className="form-error" role="alert">{translate(error)}</p>}
      <div className="form-actions"><button className="button primary" disabled={busy || generated.length > 0}><Plus aria-hidden="true" />{busy ? t("Generating…", "جارٍ الإنشاء…") : t("Generate codes", "إنشاء رموز")}</button></div>
    </form>

    {generated.length > 0 && <div className="pro-generated">
      <div className="pro-generated-heading"><h3>{t("Copy your new codes now", "انسخ رموزك الجديدة الآن")}</h3><p>{t("Full codes appear only here. Copy them before leaving this page or hiding them.", "تظهر الرموز كاملة هنا فقط. انسخها قبل مغادرة هذه الصفحة أو إخفائها.")}</p></div>
      {generated.map((entry, index) => <div className="pro-generated-row" key={entry.id}>
        <label>{t("Code ", "الرمز ")}{(index + 1).toLocaleString(locale)}<textarea dir="ltr" rows={2} value={entry.code} readOnly spellCheck={false} onFocus={(event) => event.currentTarget.select()} /></label>
        <button type="button" className="button secondary" onClick={() => { void copy(entry.code); }} aria-label={t(`Copy code ${index + 1}`, `نسخ الرمز ${(index + 1).toLocaleString(locale)}`)}><Copy aria-hidden="true" /> {t("Copy code", "نسخ الرمز")}</button>
      </div>)}
      <div className="button-group">
        <button type="button" className="button secondary" onClick={() => { void copy(generated.map((entry) => entry.code).join("\n"), true); }}><Copy aria-hidden="true" /> {t("Copy all codes", "نسخ جميع الرموز")}</button>
        <button type="button" className="button quiet" onClick={() => { setGenerated([]); setCopyNote(""); }}>{t("I’ve copied these codes", "نسخت هذه الرموز")}</button>
      </div>
      {copyNote && <p className="form-note" role="status">{translate(copyNote)}</p>}
    </div>}

    <div className="pro-code-list-heading"><h3>{t("Code history", "سجل الرموز")}</h3><button type="button" className="icon-button" aria-label={t("Refresh codes", "تحديث الرموز")} disabled={loading} onClick={() => { void refresh(); }}><RefreshCw size={18} aria-hidden="true" /></button></div>
    {listError ? <CatalogError message={listError} retry={() => { void refresh(); }} />
      : !codes ? <p className="panel-message" role="status">{t("Loading codes…", "جارٍ تحميل الرموز…")}</p>
        : codes.length === 0 ? <p className="panel-message">{t("No codes yet. Generate a code to give someone Pro access.", "لا توجد رموز بعد. أنشئ رمزًا لمنح شخص وصولًا إلى Pro.")}</p>
          : <ul className="pro-code-list">{codes.map((entry) => <li className="pro-code-row" key={entry.id}>
            <div className="pro-code-copy">
              {entry.label && <strong dir="auto">{entry.label}</strong>}
              <p><span className="pro-code-hint" dir="ltr">•••• {entry.hint.slice(-4)}</span><span>{entry.redeemed_at ? t("Used", "مستخدم") : entry.revoked_at ? t("Revoked", "ملغى") : t("Unused", "غير مستخدم")}</span></p>
              <small>{t("Created ", "أُنشئ في ")}<time dateTime={entry.created_at}>{dateLabel(entry.created_at, locale, t("Unknown date", "تاريخ غير معروف"))}</time>
                {entry.redeemed_at && <>{t(". Used ", ". استُخدم في ")}<time dateTime={entry.redeemed_at}>{dateLabel(entry.redeemed_at, locale, t("Unknown date", "تاريخ غير معروف"))}</time></>}
                {entry.revoked_at && <>{t(". Revoked ", ". أُلغي في ")}<time dateTime={entry.revoked_at}>{dateLabel(entry.revoked_at, locale, t("Unknown date", "تاريخ غير معروف"))}</time></>}
              </small>
            </div>
            {!entry.redeemed_at && !entry.revoked_at && <button type="button" className="button danger-quiet" disabled={revoking !== null} onClick={() => { void revoke(entry.id); }} aria-label={t(`Revoke code ending in ${entry.hint.slice(-4)}`, `إلغاء الرمز المنتهي بـ ${entry.hint.slice(-4)}`)}>
              {revoking === entry.id ? t("Revoking…", "جارٍ الإلغاء…") : t("Revoke code", "إلغاء الرمز")}
            </button>}
          </li>)}</ul>}
    {codes && loading && <p className="panel-message" role="status">{t("Refreshing codes…", "جارٍ تحديث الرموز…")}</p>}
  </section>;
}
