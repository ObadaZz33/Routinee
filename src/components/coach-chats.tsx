"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Pin, PinOff, RefreshCw, Trash2 } from "lucide-react";
import type { CoachChatSummary } from "@/lib/coach-history";
import { useLanguage } from "./language";
import "./coach-chats.css";

export function CoachChats({ chats, selectedId, loading, error, busy, onSelect, onPin, onDelete, onRefresh }: {
  chats: CoachChatSummary[]; selectedId: string | null; loading: boolean; error: string; busy: boolean;
  onSelect: (id: string) => void; onPin: (chat: CoachChatSummary) => void; onDelete: (chat: CoachChatSummary) => void; onRefresh: () => void;
}) {
  const { t, locale } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setExpanded(window.matchMedia("(min-width: 900px)").matches); }, []);
  const selected = chats.find(chat => chat.id === selectedId);
  return <details className="panel coach-chats" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><div><strong>{t("Your chats", "محادثاتك")}</strong><span>{selected ? selected.title : t("New chat", "محادثة جديدة")}</span></div><span className="coach-chat-count">{new Intl.NumberFormat(locale).format(chats.length)}<ChevronDown size={18} aria-hidden="true" /></span></summary>
    <div className="coach-chats-body">
      <div className="coach-chats-tools"><p>{t("Saved privately in your account.", "محفوظة بشكل خاص في حسابك.")}</p><button className="icon-button" type="button" aria-label={t("Refresh chats", "تحديث المحادثات")} disabled={loading || busy} onClick={onRefresh}><RefreshCw size={17} aria-hidden="true" /></button></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {loading && <p role="status">{t("Loading your chats…", "جارٍ تحميل محادثاتك…")}</p>}
      {!loading && !chats.length && <p className="coach-chats-empty">{t("Your first question starts a saved chat. Earlier unsaved chats cannot be recovered.", "يبدأ سؤالك الأول محادثة محفوظة. لا يمكن استرجاع المحادثات السابقة التي لم تُحفظ.")}</p>}
      <ul className="coach-chat-list">{chats.map(chat => <li key={chat.id} className={chat.id === selectedId ? "is-selected" : undefined}>
        <button className="coach-chat-open" type="button" aria-label={t(`Open chat: ${chat.title}`, `فتح المحادثة: ${chat.title}`)} aria-current={chat.id === selectedId ? "true" : undefined} disabled={busy} onClick={() => { onSelect(chat.id); if (!window.matchMedia("(min-width: 900px)").matches) setExpanded(false); }}>
          <span className="coach-chat-title" dir="auto">{chat.pinned && <Pin size={13} aria-label={t("Pinned", "مثبتة")} />}{chat.title}</span>
          <span className="coach-chat-date"><time dateTime={chat.updated_at}>{new Intl.DateTimeFormat(locale, { calendar: "gregory", month: "short", day: "numeric" }).format(new Date(chat.updated_at))}</time>{chat.id === selectedId && <strong>{t("Selected", "محددة")}</strong>}</span>
        </button>
        <div className="coach-chat-controls"><button className="icon-button" type="button" aria-label={chat.pinned ? t(`Unpin chat: ${chat.title}`, `إلغاء تثبيت المحادثة: ${chat.title}`) : t(`Pin chat: ${chat.title}`, `تثبيت المحادثة: ${chat.title}`)} disabled={busy} onClick={() => onPin(chat)}>{chat.pinned ? <PinOff size={17} aria-hidden="true" /> : <Pin size={17} aria-hidden="true" />}</button><button className="icon-button" type="button" aria-label={t(`Delete chat: ${chat.title}`, `حذف المحادثة: ${chat.title}`)} disabled={busy} onClick={() => onDelete(chat)}><Trash2 size={17} aria-hidden="true" /></button></div>
      </li>)}</ul>
      {chats.length >= 50 && <p className="coach-chats-empty">{t("You have 50 saved chats. Delete one before saving another.", "لديك ٥٠ محادثة محفوظة. احذف واحدة قبل حفظ محادثة أخرى.")}</p>}
    </div>
  </details>;
}
