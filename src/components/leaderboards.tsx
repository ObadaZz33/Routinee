"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Copy, Link2, LockKeyhole, LogOut, Plus, RefreshCw, Trash2, Trophy, Users } from "lucide-react";
import { type Board, type Score } from "@/lib/model";
import { useLanguage } from "@/components/language";
import { errorText, rpc } from "@/lib/supabase";
import { Dialog, Empty } from "./primitives";
import { ZoneField } from "./editors";
import { Retry } from "./planner";

export function Leaderboards({ boards, selected, zone, onSelect, onCreate, onRemove, notice }: {
  boards: Board[]; selected: string | null; zone: string; onSelect: (id: string) => void;
  onCreate: (name: string, zone: string) => Promise<void>; onRemove: (id: string) => Promise<void>;
  notice: (message: string, error?: boolean) => void;
}) {
  const { t } = useLanguage();
  const [creating, setCreating] = useState(false);
  const createButton = useRef<HTMLButtonElement>(null);
  const board = boards.find((entry) => entry.id === selected) ?? boards[0];
  async function removed(id: string) {
    await onRemove(id);
    requestAnimationFrame(() => createButton.current?.focus({ preventScroll: true }));
  }
  return <>
    <div className="page-heading"><div><h1>{t("Leaderboards", "لوحات الصدارة")}</h1><p>{t("Share task points with friends on a private board.", "شارك نقاط مهامك مع أصدقائك في لوحة صدارة خاصة.")}</p></div>
      <button ref={createButton} className="button primary" onClick={() => setCreating(true)}><Plus /> {t("Create leaderboard", "إنشاء لوحة صدارة")}</button>
    </div>
    {!board ? <div className="panel"><Empty icon={Trophy} title={t("Start a private leaderboard", "ابدأ لوحة صدارة خاصة")}
      detail={t("Create a board to invite friends, or open an invite link to join theirs.", "أنشئ لوحة وادعُ أصدقاءك، أو افتح رابط دعوة للانضمام إلى لوحتهم.")} /></div>
      : <div className="board-grid">
        <section className="panel board-list" aria-label={t("Your leaderboards", "لوحات الصدارة الخاصة بك")}>
          <div className="panel-heading"><h2><Users /> {t("Your boards", "لوحاتك")}</h2></div>
          {boards.map((entry) => <button className="board-link" key={entry.id}
            aria-pressed={board.id === entry.id} onClick={() => onSelect(entry.id)}>
            <span><LockKeyhole size={17} /> {entry.name}</span>
            {entry.is_owner && <small>{t("Owner", "المالك")}</small>}
          </button>)}
        </section>
        <Standings key={board.id} board={board} notice={notice} onRemove={removed} />
      </div>}
    {creating && <NewBoard zone={zone} onClose={() => setCreating(false)} onSave={async (name, timeZone) => {
      await onCreate(name, timeZone);
      setCreating(false);
    }} />}
  </>;
}

function NewBoard({ zone, onClose, onSave }: {
  zone: string; onClose: () => void; onSave: (name: string, zone: string) => Promise<void>;
}) {
  const { t, translate } = useLanguage();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const input = new FormData(event.currentTarget);
    setBusy(true); setError("");
    try { await onSave(String(input.get("name") ?? "").trim(), String(input.get("timezone"))); }
    catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }
  return <Dialog title={t("Create leaderboard", "إنشاء لوحة صدارة")} onClose={onClose}>
    <form className="form" onSubmit={save}>
      <label>{t("Leaderboard name", "اسم لوحة الصدارة")}<input name="name" maxLength={80} required autoFocus /></label>
      <ZoneField value={zone} />
      <p className="field-hint">{t("Weekly scores reset on Monday in this time zone.", "تُصفّر النقاط الأسبوعية يوم الإثنين وفق هذه المنطقة الزمنية.")}</p>
      {error && <p className="form-error" role="alert">{translate(error)}</p>}
      <div className="form-actions"><button className="button primary" disabled={busy}>{busy ? t("Creating…", "جارٍ الإنشاء…") : t("Create board", "إنشاء اللوحة")}</button></div>
    </form>
  </Dialog>;
}

function Standings({ board, notice, onRemove }: {
  board: Board; notice: (message: string, error?: boolean) => void; onRemove: (id: string) => Promise<void>;
}) {
  const { t, locale, translate } = useLanguage();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const [weekly, setWeekly] = useState(true);
  const [scoreResult, setScoreResult] = useState<{ weekly: boolean; rows: Score[]; error: string } | null>(null);
  const [reload, setReload] = useState(0);
  const [invite, setInvite] = useState<string | null | undefined>(undefined);
  const [inviteError, setInviteError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [manualLink, setManualLink] = useState("");
  const [confirmExit, setConfirmExit] = useState(false);
  const [exitError, setExitError] = useState("");
  const result = scoreResult?.weekly === weekly ? scoreResult : null;
  const me = result?.rows.find((row) => row.is_me);

  useEffect(() => {
    let stale = false;
    rpc<Score[]>("board_scores", { p_board: board.id, p_weekly: weekly }).then(
      (rows) => { if (!stale) setScoreResult({ weekly, rows: rows ?? [], error: "" }); },
      (err) => { if (!stale) setScoreResult({ weekly, rows: [], error: errorText(err) }); },
    );
    return () => { stale = true; };
  }, [board.id, weekly, reload]);

  useEffect(() => {
    if (!board.is_owner) return;
    let stale = false;
    rpc<string | null>("board_invite", { p_board: board.id, p_action: "get" }).then(
      (value) => { if (!stale) setInvite(value); },
      (err) => { if (!stale) setInviteError(errorText(err)); },
    );
    return () => { stale = true; };
  }, [board.id, board.is_owner]);

  async function changeInvite(action: "revoke" | "regenerate") {
    setBusy(true); setInviteError(""); setManualLink("");
    try {
      setInvite(await rpc<string | null>("board_invite", { p_board: board.id, p_action: action }));
      setConfirmRevoke(false);
      notice(action === "revoke" ? "Invite link revoked." : "New invite link ready.");
    } catch (err) { setInviteError(errorText(err)); }
    finally { setBusy(false); }
  }

  async function copy() {
    if (!invite) return;
    const url = new URL("/", window.location.origin);
    url.searchParams.set("invite", invite);
    try { await navigator.clipboard.writeText(url.href); notice("Invite link copied."); }
    catch { setManualLink(url.href); }
  }

  async function removeBoard() {
    if (busy) return;
    setBusy(true); setExitError("");
    try {
      await rpc(board.is_owner ? "board_delete" : "board_leave", { p_board: board.id });
      setConfirmExit(false);
      notice(board.is_owner ? "Leaderboard deleted." : "You left the leaderboard.");
      await onRemove(board.id);
    } catch (err) { setExitError(errorText(err)); }
    finally { setBusy(false); }
  }

  return <section className="panel standings">
    <div className="panel-heading board-heading">
      <div><h2><Trophy /> {board.name}</h2><p>{t("Monday start", "يبدأ الأسبوع يوم الإثنين")} · {board.timezone.replaceAll("_", " ")}</p></div>
      <div className="button-group">
        <button className="icon-button" aria-label={t("Refresh scores", "تحديث النقاط")} onClick={() => { setScoreResult(null); setReload((n) => n + 1); }}><RefreshCw size={17} /></button>
        <div className="segmented" aria-label={t("Scoring period", "فترة احتساب النقاط")}>
          <button aria-pressed={weekly} onClick={() => setWeekly(true)}>{t("Weekly", "أسبوعيًا")}</button>
          <button aria-pressed={!weekly} onClick={() => setWeekly(false)}>{t("All time", "كل الفترات")}</button>
        </div>
      </div>
    </div>
    {me && <div className="rank-summary">{t("Your position", "ترتيبك")} <strong>#{number.format(me.rank)}</strong><span>{number.format(me.score)} {t("points", "نقطة")}</span></div>}
    {!result ? <p className="panel-message" role="status">{t("Loading scores…", "جارٍ تحميل النقاط…")}</p>
      : result.error ? <div className="panel-message"><p role="alert">{translate(result.error)}</p><Retry onClick={() => setReload((n) => n + 1)} /></div>
        : <table className="score-table">
          <thead><tr><th scope="col">{t("Rank", "الترتيب")}</th><th scope="col">{t("Member", "العضو")}</th><th scope="col">{t("Points", "النقاط")}</th></tr></thead>
          <tbody>{result.rows.map((score, index) => <tr className={score.is_me ? "is-me" : ""} key={index}>
            <td>{number.format(score.rank)}</td><th scope="row">{score.display_name}{score.is_me && <small>{t("You", "أنت")}</small>}</th><td>{number.format(score.score)}</td>
          </tr>)}</tbody>
        </table>}
    {board.is_owner && <div className="invite-area">
      <h3><Link2 size={18} /> {t("Invite link", "رابط الدعوة")}</h3>
      <p>{invite ? t("Anyone with this link can request to join by signing in and choosing Join leaderboard.", "يمكن لأي شخص لديه هذا الرابط طلب الانضمام عبر تسجيل الدخول واختيار «الانضمام إلى لوحة الصدارة».") : t("Generate a link to invite friends to this board.", "أنشئ رابطًا لدعوة أصدقائك إلى هذه اللوحة.")}</p>
      <div className="button-group">
        {invite && <button className="button secondary" onClick={copy}><Copy size={16} /> {t("Copy invite link", "نسخ رابط الدعوة")}</button>}
        {invite !== undefined && <button className="button quiet" disabled={busy} onClick={() => changeInvite("regenerate")}>{invite ? t("Regenerate link", "إنشاء رابط جديد") : t("Generate link", "إنشاء رابط")}</button>}
        {invite && (confirmRevoke
          ? <button className="button danger" disabled={busy} onClick={() => changeInvite("revoke")}>{t("Confirm revoke", "تأكيد الإلغاء")}</button>
          : <button className="button danger-quiet" disabled={busy} onClick={() => setConfirmRevoke(true)}>{t("Revoke link", "إلغاء الرابط")}</button>)}
      </div>
      {manualLink && <label className="manual-link">{t("Copy this link", "انسخ هذا الرابط")}<input dir="ltr" value={manualLink} readOnly onFocus={(event) => event.currentTarget.select()} /></label>}
      {inviteError && <p className="form-error" role="alert">{translate(inviteError)}</p>}
    </div>}
    <div className="board-actions">
      <button className="button danger-quiet" disabled={busy} onClick={() => { setExitError(""); setConfirmExit(true); }}>
        {board.is_owner ? <Trash2 size={17} aria-hidden="true" /> : <LogOut size={17} aria-hidden="true" />}
        {board.is_owner ? t("Delete leaderboard", "حذف لوحة الصدارة") : t("Leave leaderboard", "مغادرة لوحة الصدارة")}
      </button>
    </div>
    {confirmExit && <Dialog title={board.is_owner ? t("Delete leaderboard", "حذف لوحة الصدارة") : t("Leave leaderboard", "مغادرة لوحة الصدارة")}
      dismissible={!busy} onClose={() => setConfirmExit(false)}>
      <div className="board-exit-copy">
        <p><strong>{board.name}</strong></p>
        {board.is_owner ? <>
          <p>{t("This leaderboard will be removed for everyone and its invite links will stop working. This cannot be undone.", "ستُحذف لوحة الصدارة هذه لدى الجميع، وستتوقف روابط دعوتها عن العمل. لا يمكن التراجع عن هذا الإجراء.")}</p>
          <p>{t("Your personal tasks, goals and points will stay.", "ستبقى مهامك وأهدافك ونقاطك الشخصية محفوظة.")}</p>
        </> : <>
          <p>{t("You will leave this leaderboard. Your personal tasks, goals and points will stay.", "ستغادر لوحة الصدارة هذه. ستبقى مهامك وأهدافك ونقاطك الشخصية محفوظة.")}</p>
          <p>{t("You can rejoin with a valid invite. If you rejoin, this board counts points earned after you rejoin.", "يمكنك الانضمام مجددًا بدعوة صالحة. عند عودتك، ستحتسب هذه اللوحة النقاط التي تكسبها بعد إعادة الانضمام.")}</p>
        </>}
        {exitError && <p className="form-error" role="alert">{translate(exitError)}</p>}
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={() => setConfirmExit(false)}>{t("Cancel", "إلغاء")}</button>
          <button type="button" className="button danger" disabled={busy} onClick={removeBoard}>
            {busy ? board.is_owner ? t("Deleting…", "جارٍ الحذف…") : t("Leaving…", "جارٍ المغادرة…") : board.is_owner ? t("Delete leaderboard", "حذف لوحة الصدارة") : t("Leave leaderboard", "مغادرة لوحة الصدارة")}
          </button>
        </div>
      </div>
    </Dialog>}
  </section>;
}
