"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, CalendarDays, MessageCircle, Plus, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { trackSave } from "@/lib/save-feedback";
import type { Language } from "@/lib/locale";
import { cleanPlanTask, latestPlanDate, type PlanTask } from "@/lib/coach-plan.js";
import { boundedCoachHistory, coachPlan, hydrateCoachChat, sortCoachChats, type CoachPlan as Plan, type CoachMessage as Message, type CoachReply as Reply, type CoachContext as Context, type CoachChatSummary, type CoachSavedChat } from "@/lib/coach-history";
import { useLanguage } from "./language";
import { Dialog } from "./primitives";
import { CoachChats } from "./coach-chats";
import "./coach-plans.css";

type Status = { is_pro: boolean; remaining: number; limit: number; resets_at: string; available: boolean };
type Submission = { message: string; language: Language; include_plan: boolean; conversation_id: string; request_id: string; retry_of?: string; history: Message[] };
type FailedQuestion = { message: string; history: Message[]; conversationId: string; requestId: string; confirmedFailed: boolean; submission?: Submission };
type ReviewTask = PlanTask & { selected: boolean };
type PlanReview = { tasks: ReviewTask[]; submitted: PlanTask[] | null; state: "editing" | "applying" | "uncertain" | "applied"; error: string; count: number };
type AppliedPlan = { count: number; created_ids: string[]; already_applied: boolean };
class AccountChangedError extends Error {}
const starters = [["Help me plan a realistic day", "ساعدني في وضع خطة واقعية ليومي"], ["How can I build a steadier routine?", "كيف أبني روتيناً أكثر انتظاماً؟"], ["What should I focus on this week?", "على ماذا أركز هذا الأسبوع؟"]];

async function authorization(expectedUserId: string) {
  if (!supabase) throw new Error("Sign in again to use your coach.");
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) throw new Error("Sign in again to use your coach.");
  if (data.session.user.id !== expectedUserId) throw new AccountChangedError("Your account changed. Reload the page to open your coach.");
  return `Bearer ${data.session.access_token}`;
}

function dateLabel(value: string, locale: string) {
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(locale, { calendar: "gregory", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date);
}

async function errorMessage(response: Response) {
  const body: unknown = await response.json().catch(() => null);
  if (body && typeof body === "object" && "error" in body && typeof body.error === "string") return body.error;
  if (response.status === 401) return "Your session has expired. Sign in again to continue.";
  if (response.status === 403) return "Sign in again to use AI coach.";
  if (response.status === 429) return "Your coach allowance is unavailable right now. Check your allowance and try again later.";
  return "The coach could not answer. Check your connection and try again.";
}

async function chatRpc<T>(userId: string, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<T> {
  const run = async () => {
    await authorization(userId);
    if (!supabase || signal.aborted) throw new DOMException("Aborted", "AbortError");
    const { data, error } = await supabase.rpc(name, args).abortSignal(signal);
    await authorization(userId);
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    if (error) throw error;
    return data as T;
  };
  return name === "coach_chat_pin" || name === "coach_chat_delete" ? trackSave(`${name}:${args.p_chat}`, run) : run();
}

function todayInZone(timezone: string) {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
}

export function CoachPage({ userId, onPlanApplied, resetAction }: {
  userId: string; onPlanApplied?: () => Promise<void>; resetAction?: (disabled: boolean) => ReactNode;
}) {
  const { language, locale, t, translate } = useLanguage();
  // Saved content stays on the private account RPCs. This mounted view uses no
  // browser storage and discards local content across account/page lifecycles.
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [context, setContext] = useState<Context | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const [failedQuestion, setFailedQuestion] = useState<FailedQuestion | null>(null);
  const [reviews, setReviews] = useState<Record<string, PlanReview>>({});
  const [openPlanId, setOpenPlanId] = useState<string | null>(null);
  const [chats, setChats] = useState<CoachChatSummary[]>([]);
  const [chatsLoading, setChatsLoading] = useState(true);
  const [chatsError, setChatsError] = useState("");
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState("");
  const [savedPending, setSavedPending] = useState<string | null>(null);
  const [turnCount, setTurnCount] = useState(0);
  const [deleteChat, setDeleteChat] = useState<CoachChatSummary | null>(null);
  const [chatBusy, setChatBusy] = useState(false);
  const [showLatest, setShowLatest] = useState(false);
  const active = useRef(true);
  const sequence = useRef(0);
  const sending = useRef(false);
  const request = useRef<AbortController | null>(null);
  const statusRequest = useRef<AbortController | null>(null);
  const planRequest = useRef<AbortController | null>(null);
  const chatsRequest = useRef<AbortController | null>(null);
  const chatRequest = useRef<AbortController | null>(null);
  const mutationRequest = useRef<AbortController | null>(null);
  const selectedChat = useRef<string | null>(null);
  const uncertainSubmission = useRef<FailedQuestion | null>(null);
  const accountGeneration = useRef(0);
  const listMutation = useRef(false);
  const planGeneration = useRef(0);
  const applying = useRef(false);
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const page = useRef<HTMLDivElement | null>(null);
  const composer = useRef<HTMLFormElement | null>(null);
  const transcript = useRef<HTMLDivElement | null>(null);
  const followLatest = useRef(true);

  const clearConversation = useCallback((clearReviews = true) => {
    followLatest.current = true; setShowLatest(false);
    sequence.current++;
    request.current?.abort();
    chatRequest.current?.abort();
    planRequest.current?.abort();
    planGeneration.current++;
    applying.current = false;
    sending.current = false;
    setMessages([]); setDraft(""); setContext(null); setFailure(""); setFailedQuestion(null); setPending(false);
    if (clearReviews) setReviews({});
    setOpenPlanId(null); setSavedPending(null); setTurnCount(0); setChatError(""); setChatLoading(false);
    selectedChat.current = null; setSelectedChatId(null);
    uncertainSubmission.current = null;
  }, []);

  const clearAccountContent = useCallback(() => {
    accountGeneration.current++;
    clearConversation();
    statusRequest.current?.abort(); chatsRequest.current?.abort(); mutationRequest.current?.abort();
    listMutation.current = false;
    setChats([]); setChatsLoading(false); setChatsError(""); setDeleteChat(null); setChatBusy(false);
  }, [clearConversation]);

  const accountFailure = useCallback((error: unknown) => {
    if (!(error instanceof AccountChangedError)) return false;
    clearAccountContent(); setStatus(null); setStatusError(error.message);
    return true;
  }, [clearAccountContent]);

  const fetchChat = useCallback(async (id: string, current: number, quiet = false, preserveDraft = false) => {
    chatRequest.current?.abort();
    const controller = new AbortController(); chatRequest.current = controller;
    if (!quiet) { setChatLoading(true); setChatError(""); }
    try {
      const result = await chatRpc<CoachSavedChat>(userId, "coach_chat", { p_chat: id }, controller.signal);
      if (!active.current || current !== sequence.current || selectedChat.current !== id || controller.signal.aborted) return;
      const hydrated = hydrateCoachChat(result);
      const uncertain = uncertainSubmission.current?.conversationId === id ? uncertainSubmission.current : null;
      const knownTurn = uncertain ? result.turns.find(turn => turn.id === uncertain.requestId) : null;
      const unresolved = uncertain && !knownTurn ? uncertain : null;
      const viewMessages: Message[] = unresolved ? [...hydrated.messages.filter(message => message.turnId !== unresolved.submission?.retry_of), { role: "user", content: unresolved.message, turnId: unresolved.requestId, state: "uncertain" }] : hydrated.messages;
      if (knownTurn) uncertainSubmission.current = null;
      setMessages(viewMessages); setContext(hydrated.context); setSavedPending(hydrated.pendingTurn); setTurnCount(result.turns.length); setChatError("");
      if (!unresolved) setFailure("");
      setFailedQuestion(unresolved ?? (hydrated.failedTurn ? { message: hydrated.failedTurn.question, history: boundedCoachHistory(hydrated.messages, {}), conversationId: id, requestId: hydrated.failedTurn.id, confirmedFailed: true } : null));
      // Do not clear a member's unsent question when another tab has a pending
      // request. Loading a complete answer can resolve an uncertain response.
      if (!hydrated.pendingTurn && !preserveDraft) setDraft(unresolved?.message ?? hydrated.failedTurn?.question ?? "");
      setReviews(previous => {
        const next = { ...previous };
        for (const message of hydrated.messages) if (message.plan && message.plan.appliedCount !== null && message.plan.appliedCount !== undefined) {
          const plan = message.plan;
          next[plan.id] = { tasks: previous[plan.id]?.tasks ?? plan.tasks.map(task => ({ ...task, selected: true })), submitted: previous[plan.id]?.submitted ?? plan.tasks, state: "applied", count: plan.appliedCount!, error: "" };
        }
        return next;
      });
    } catch (error) {
      if (!active.current || current !== sequence.current || controller.signal.aborted) return;
      if (accountFailure(error)) return;
      if (!quiet) setChatError("Could not open this saved chat. Refresh your chats and try again.");
    } finally { if (active.current && current === sequence.current && !controller.signal.aborted) setChatLoading(false); }
  }, [accountFailure, userId]);

  const openChat = useCallback((id: string) => {
    clearConversation(false);
    selectedChat.current = id; setSelectedChatId(id);
    void fetchChat(id, sequence.current);
  }, [clearConversation, fetchChat]);

  const refreshChats = useCallback(async (autoOpen = false) => {
    chatsRequest.current?.abort();
    const controller = new AbortController(); chatsRequest.current = controller;
    const current = accountGeneration.current;
    setChatsLoading(true);
    try {
      const result = await chatRpc<CoachChatSummary[]>(userId, "coach_chats", {}, controller.signal);
      if (!active.current || current !== accountGeneration.current || controller.signal.aborted) return;
      setChats(sortCoachChats(result)); setChatsError("");
      if (autoOpen && !selectedChat.current && result.length) {
        const recent = [...result].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
        openChat(recent.id);
      }
    } catch (error) {
      if (!active.current || current !== accountGeneration.current || controller.signal.aborted) return;
      if (!accountFailure(error)) setChatsError("Could not load your saved chats. Try again.");
    } finally { if (active.current && current === accountGeneration.current && !controller.signal.aborted) setChatsLoading(false); }
  }, [accountFailure, openChat, userId]);

  const refreshStatus = useCallback(async () => {
    statusRequest.current?.abort();
    const controller = new AbortController();
    statusRequest.current = controller;
    const current = accountGeneration.current;
    try {
      const token = await authorization(userId);
      if (controller.signal.aborted) return;
      const response = await fetch("/api/coach", { headers: { authorization: token }, cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(await errorMessage(response));
      const result = await response.json() as Status;
      if (active.current && current === accountGeneration.current && !controller.signal.aborted) { setStatus(result); setStatusError(""); }
    } catch (error) {
      if (active.current && current === accountGeneration.current && !controller.signal.aborted) {
        if (accountFailure(error)) return;
        setStatusError(error instanceof Error ? error.message : "Your coach could not be opened. Try again.");
      }
    }
  }, [accountFailure, userId]);

  useEffect(() => {
    active.current = true;
    function pagehide() {
      if (!active.current) return;
      // Clear the DOM before a browser freezes this document in its back cache.
      flushSync(() => { clearAccountContent(); setStatus(null); setStatusError(""); });
      active.current = false;
    }
    function pageshow(event: PageTransitionEvent) {
      if (!event.persisted) return;
      active.current = true;
      flushSync(() => { clearAccountContent(); setStatus(null); setStatusError(""); });
      void refreshStatus(); void refreshChats(true);
    }
    window.addEventListener("pagehide", pagehide);
    window.addEventListener("pageshow", pageshow);
    void refreshStatus(); void refreshChats(true);
    return () => {
      window.removeEventListener("pagehide", pagehide);
      window.removeEventListener("pageshow", pageshow);
      active.current = false;
      sequence.current++;
      request.current?.abort();
      statusRequest.current?.abort();
      planRequest.current?.abort();
      chatsRequest.current?.abort(); chatRequest.current?.abort(); mutationRequest.current?.abort();
      accountGeneration.current++;
      planGeneration.current++;
    };
  }, [clearAccountContent, refreshChats, refreshStatus, userId]);

  useEffect(() => {
    if (!status?.resets_at) return;
    const delay = Date.parse(status.resets_at) - Date.now();
    if (delay < 0 || !Number.isFinite(delay)) return;
    const timer = window.setTimeout(() => { void refreshStatus(); }, Math.min(delay + 1000, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [status?.resets_at, refreshStatus]);

  useEffect(() => {
    const element = transcript.current;
    if (!element) return;
    if (followLatest.current) { element.scrollTop = element.scrollHeight; setShowLatest(false); }
    else setShowLatest(element.scrollHeight - element.clientHeight - element.scrollTop > 64);
  }, [messages, pending, failure]);

  useEffect(() => {
    const element = page.current;
    const viewport = window.visualViewport;
    if (!element || !viewport) return;
    let frame = 0;
    function update() {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const focused = !!composer.current?.contains(document.activeElement);
        const inset = Math.max(0, window.innerHeight - viewport!.height - viewport!.offsetTop);
        const keyboardOpen = focused && inset > 120 && window.matchMedia("(max-width: 700px)").matches;
        element!.style.setProperty("--coach-keyboard-inset", `${keyboardOpen ? inset : 0}px`);
        element!.style.setProperty("--coach-visible-height", `${viewport!.height}px`);
        element!.toggleAttribute("data-keyboard-open", keyboardOpen);
        if (!keyboardOpen || !composer.current) return;
        const rect = composer.current.getBoundingClientRect();
        const bottom = viewport!.offsetTop + viewport!.height - 12;
        if (rect.bottom > bottom) window.scrollBy({ top: rect.bottom - bottom, behavior: "instant" });
        else if (rect.top < viewport!.offsetTop + 12) window.scrollBy({ top: rect.top - viewport!.offsetTop - 12, behavior: "instant" });
      });
    }
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    element.addEventListener("focusin", update);
    element.addEventListener("focusout", update);
    update();
    return () => {
      window.cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      element.removeEventListener("focusin", update);
      element.removeEventListener("focusout", update);
    };
  }, []);

  function scrollToLatest() {
    if (!transcript.current) return;
    followLatest.current = true; setShowLatest(false);
    transcript.current.scrollTop = transcript.current.scrollHeight;
    transcript.current.focus({ preventScroll: true });
  }

  function newChat() {
    clearConversation(false);
    const id = crypto.randomUUID(); selectedChat.current = id; setSelectedChatId(id);
    window.requestAnimationFrame(() => textarea.current?.focus());
    void refreshStatus();
  }

  async function send(retry?: FailedQuestion) {
    const message = retry?.message ?? draft.trim();
    if (!message || message.length > 1500 || sending.current || chatLoading || savedPending || !status || !status.available || status.remaining <= 0 || (!retry && turnCount >= 100)) return;
    if (!selectedChat.current && chats.length >= 50) { setChatsError("You have 50 saved chats. Delete one before saving another."); return; }
    // A failed read cannot establish whether begin committed. Replay that exact
    // submission until the server confirms complete/pending/failed; only a
    // confirmed failed turn may be replaced with a fresh retry UUID.
    const replay = retry && !retry.confirmedFailed ? retry.submission : undefined;
    const conversationId = replay?.conversation_id ?? retry?.conversationId ?? selectedChat.current ?? crypto.randomUUID();
    const requestId = replay?.request_id ?? crypto.randomUUID();
    selectedChat.current = conversationId; setSelectedChatId(conversationId);
    const fields = { message, language, include_plan: true, conversation_id: conversationId, request_id: requestId, ...(retry?.confirmedFailed ? { retry_of: retry.requestId } : {}) };
    const history = replay?.history ?? boundedCoachHistory(retry?.history ?? messages, fields);
    const submission: Submission = replay ?? { ...fields, history };
    if (!replay) uncertainSubmission.current = null;
    const current = ++sequence.current;
    const controller = new AbortController();
    request.current = controller;
    followLatest.current = true; setShowLatest(false);
    sending.current = true;
    setPending(true); setFailure(""); setFailedQuestion(null);
    setDraft("");
    setMessages(previous => [...(retry ? previous.filter(entry => entry.turnId !== retry.requestId) : previous), { role: "user", content: message, turnId: requestId, state: "pending" }]);
    if (!retry) setTurnCount(previous => previous + 1);
    try {
      const token = await authorization(userId);
      if (controller.signal.aborted) return;
      const response = await fetch("/api/coach", {
        method: "POST", headers: { authorization: token, "content-type": "application/json" },
        cache: "no-store", signal: controller.signal, body: JSON.stringify(submission),
      });
      if (!response.ok) {
        const body: unknown = await response.clone().json().catch(() => null);
        const code = body && typeof body === "object" && "code" in body ? body.code : null;
        if (code === "chat_pending" || code === "chat_failed") {
          setMessages(previous => previous.filter(entry => entry.turnId !== requestId));
          setDraft(message);
          if (code === "chat_pending") setSavedPending("pending");
          await fetchChat(conversationId, current, false, true);
          void refreshChats();
          return;
        }
        throw new Error(await errorMessage(response));
      }
      const result = await response.json() as Reply;
      if (!active.current || current !== sequence.current) return;
      await authorization(userId);
      if (!active.current || current !== sequence.current || controller.signal.aborted) return;
      if (result.conversation_id && result.conversation_id !== conversationId || result.request_id && result.request_id !== requestId) throw new Error("The saved reply could not be verified. Refresh this chat.");
      uncertainSubmission.current = null;
      const plan = coachPlan(result);
      setMessages(previous => [...previous.map(entry => entry.turnId === requestId ? { ...entry, state: "complete" as const } : entry), { role: "assistant", content: result.reply, turnId: requestId, state: "complete", ...(plan ? { plan } : {}) }]);
      setContext(result.context);
      setStatus(previous => previous && { ...previous, remaining: result.remaining, resets_at: result.resets_at });
      void refreshChats();
    } catch (error) {
      if (!active.current || current !== sequence.current || controller.signal.aborted) return;
      if (error instanceof AccountChangedError) {
        accountFailure(error);
        return;
      }
      setFailure(error instanceof Error ? error.message : "The coach could not answer. Try again.");
      const uncertain: FailedQuestion = { message, history, conversationId, requestId, confirmedFailed: false, submission };
      uncertainSubmission.current = uncertain;
      setFailedQuestion(uncertain);
      setMessages(previous => previous.map(entry => entry.turnId === requestId ? { ...entry, state: "uncertain" as const } : entry));
      setDraft(message);
      // Failed inference may consume an attempt. Read the authoritative allowance.
      void refreshStatus();
      void refreshChats();
      setChatLoading(true);
      void fetchChat(conversationId, current, true);
    } finally {
      if (active.current && current === sequence.current) {
        sending.current = false; setPending(false);
        window.requestAnimationFrame(() => { if (followLatest.current && !document.querySelector("dialog[open]")) textarea.current?.focus({ preventScroll: true }); });
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void send(); }
  const allowanceBlocked = !status || !status.available || status.remaining <= 0;
  const newChatAtLimit = chats.length >= 50 && !chats.some(chat => chat.id === selectedChatId);
  const blocked = allowanceBlocked || chatLoading || !!chatError || !!savedPending || turnCount >= 100 || newChatAtLimit;
  const openPlan = messages.find(message => message.plan?.id === openPlanId)?.plan;
  const review = openPlanId ? reviews[openPlanId] : undefined;

  function reviewPlan(plan: Plan) {
    setReviews(previous => previous[plan.id] ? previous : { ...previous, [plan.id]: { tasks: plan.tasks.map(task => ({ ...task, selected: true })), submitted: plan.appliedCount != null ? plan.tasks : null, state: plan.appliedCount != null ? "applied" : "editing", error: "", count: plan.appliedCount ?? 0 } });
    setOpenPlanId(plan.id);
  }

  async function mutateChat(chat: CoachChatSummary, deleting: boolean) {
    if (listMutation.current) return;
    listMutation.current = true; setChatBusy(true); setChatsError("");
    const controller = new AbortController(); mutationRequest.current = controller;
    const current = accountGeneration.current;
    if (deleting && selectedChat.current === chat.id) newChat();
    try {
      await chatRpc(userId, deleting ? "coach_chat_delete" : "coach_chat_pin", { p_chat: chat.id, p_expected_user: userId, ...(!deleting ? { p_pinned: !chat.pinned } : {}) }, controller.signal);
      if (!active.current || current !== accountGeneration.current || controller.signal.aborted) return;
      setDeleteChat(null); await refreshChats();
    } catch (error) {
      if (!active.current || current !== accountGeneration.current || controller.signal.aborted) return;
      if (!accountFailure(error)) setChatsError(deleting ? "Could not delete this chat. Try again." : "Could not change this chat’s pin. Try again.");
    } finally { if (active.current && current === accountGeneration.current) { listMutation.current = false; setChatBusy(false); } }
  }

  function editPlanTask(index: number, changes: Partial<ReviewTask>) {
    if (!openPlanId) return;
    setReviews(previous => {
      const current = previous[openPlanId];
      if (!current || current.submitted || current.state !== "editing") return previous;
      return { ...previous, [openPlanId]: { ...current, error: "", tasks: current.tasks.map((task, row) => row === index ? { ...task, ...changes } : task) } };
    });
  }

  async function applyPlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!openPlan || !review || applying.current || review.state === "applied" || !supabase) return;
    const planClient = supabase;
    const id = openPlan.id;
    const current = planGeneration.current;
    const selected = review.tasks.filter(task => task.selected);
    const sanitized = selected.map(task => cleanPlanTask(task, todayInZone(openPlan.timezone)));
    if (!review.submitted && (!selected.length || sanitized.some(task => task === null))) {
      setReviews(previous => ({ ...previous, [id]: { ...previous[id], error: t("Select at least one task and check each title, real date and deadline. Dates may be up to one year ahead.", "اختر مهمة واحدة على الأقل، وراجع العنوان والتاريخ الصحيح والموعد النهائي لكل مهمة. يمكن أن تكون التواريخ خلال سنة قادمة.") } }));
      return;
    }
    // Freeze the exact first approved payload. A lost response may still mean
    // the atomic batch was saved; retries must use the same UUID and fields.
    const submitted = review.submitted ?? (sanitized as PlanTask[]);
    const controller = new AbortController();
    let timedOut = false;
    let validationRejected = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 20000);
    planRequest.current = controller;
    applying.current = true;
    setReviews(previous => ({ ...previous, [id]: { ...previous[id], submitted, state: "applying", error: "" } }));
    try {
      await trackSave(`coach_apply_plan:${id}`, async () => {
        await authorization(userId);
        if (timedOut) throw new Error("Plan request timed out");
        if (controller.signal.aborted) return;
        const { data, error, status: rpcStatus } = await planClient.rpc("coach_apply_plan", { p_request: id, p_tasks: submitted, p_expected_user: userId }).abortSignal(controller.signal);
        // An explicit first-attempt validation rollback created no tasks. A
        // previously ambiguous request must keep its exact approved payload.
        validationRejected = !review.submitted && rpcStatus === 400 && error?.code === "22023"
          && ["Choose between one and six valid tasks.", "Check every task title, date and deadline.", "Choose a real date for every task.", "Choose dates no more than one year ahead."].includes(error.message);
        if (timedOut) throw new Error("Plan request timed out");
        if (!active.current || current !== planGeneration.current || controller.signal.aborted) return;
        await authorization(userId);
        if (timedOut) throw new Error("Plan request timed out");
        if (!active.current || current !== planGeneration.current || controller.signal.aborted) return;
        if (error) throw error;
        const result = data as AppliedPlan | null;
        if (!result || !Number.isInteger(result.count) || result.count !== submitted.length || !Array.isArray(result.created_ids) || result.created_ids.length !== result.count) throw new Error("Invalid plan result");
        setReviews(previous => ({ ...previous, [id]: { ...previous[id], state: "applied", count: result.count, error: "" } }));
        try { await onPlanApplied?.(); }
        catch {
          if (active.current && current === planGeneration.current) setReviews(previous => ({ ...previous, [id]: { ...previous[id], error: t("Your tasks were added. Reopen Home to refresh your planner.", "أُضيفت مهامك. أعد فتح الصفحة الرئيسية لتحديث مخططك.") } }));
        }
      });
    } catch (error) {
      if (!active.current || current !== planGeneration.current || (controller.signal.aborted && !timedOut)) return;
      if (error instanceof AccountChangedError) { accountFailure(error); return; }
      if (validationRejected) {
        setReviews(previous => ({ ...previous, [id]: { ...previous[id], submitted: null, state: "editing", error: t("No tasks were added. Check the titles, dates and deadlines, then try again.", "لم تُضف أي مهمة. راجع العناوين والتواريخ والمواعيد النهائية ثم حاول مجدداً.") } }));
        return;
      }
      setReviews(previous => ({ ...previous, [id]: { ...previous[id], state: "uncertain", error: t("We could not confirm whether the tasks were added. Retry this same plan to check safely. Its details are locked to prevent duplicates.", "لم نتمكن من تأكيد إضافة المهام. أعد محاولة الخطة نفسها للتحقق بأمان. قُفلت تفاصيلها لمنع تكرار المهام.") } }));
    } finally {
      window.clearTimeout(timeout);
      if (active.current && current === planGeneration.current) applying.current = false;
    }
  }

  return <div className="coach-page" ref={page}>
    <div className="page-heading coach-heading">
      <div><h1>{t("AI coach", "المدرّب الذكي")}</h1><p>{t("A clearer next step, shaped around your planner.", "خطوة تالية أوضح، تناسب جدولك وأهدافك.")}</p></div>
      <div className="button-group">{resetAction?.(pending || chatBusy)}<button className="button secondary" type="button" onClick={newChat}><Plus aria-hidden="true" /> {t("New chat", "محادثة جديدة")}</button></div>
    </div>

    <div className="coach-privacy"><ShieldCheck size={20} aria-hidden="true" /><p>{t("Chats are saved privately in your account until you delete them. Cloudflare processes your question and your own planner summary, including recent habit progress and focus time, to generate a reply. The source summaries are kept out of chat history.", "تُحفظ المحادثات بشكل خاص في حسابك حتى تحذفها. تعالج Cloudflare سؤالك وملخص مخططك الخاص، بما فيه تقدّم العادات ووقت التركيز مؤخراً، لإنشاء الرد. لا تُحفظ الملخصات الأصلية في سجل المحادثة.")}</p></div>

    <CoachChats chats={chats} selectedId={selectedChatId} loading={chatsLoading} error={chatsError ? t(chatsError, chatsError.includes("50") ? "لديك ٥٠ محادثة محفوظة. احذف واحدة قبل حفظ محادثة أخرى." : chatsError.includes("delete") ? "تعذّر حذف هذه المحادثة. حاول مجدداً." : chatsError.includes("pin") ? "تعذّر تغيير تثبيت هذه المحادثة. حاول مجدداً." : "تعذّر تحميل محادثاتك المحفوظة. حاول مجدداً.") : ""} busy={chatBusy} onSelect={openChat} onPin={chat => { void mutateChat(chat, false); }} onDelete={setDeleteChat} onRefresh={() => { void refreshChats(); }} />

    {statusError && <section className="panel coach-access"><p className="form-error" role="alert">{translate(statusError)}</p><button className="button secondary" type="button" onClick={() => { void refreshStatus(); }}><RefreshCw aria-hidden="true" /> {t("Try again", "حاول مجدداً")}</button></section>}
    {!status && !statusError && <p className="loading" role="status">{t("Opening your coach…", "جارٍ فتح المدرّب…")}</p>}
    <section className="panel coach-conversation" aria-label={t("Chat with your coach", "تحدث مع المدرّب")}>
            <div className="coach-toolbar">
              <div className="coach-toolbar-title"><span className="coach-small-mark"><Sparkles size={19} aria-hidden="true" /></span><div><h2>{t("Your planning companion", "رفيقك في التخطيط")}</h2><p>{t("Suggestions only. Your coach cannot edit your planner.", "اقتراحات فقط. لا يستطيع المدرّب تعديل مخططك.")}</p></div></div>
              {status && <div className="coach-allowance" role="status"><strong>{t(`${status.remaining} of ${status.limit} ${status.limit === 1 ? "question" : "questions"} left today`, `المتبقي اليوم: ${new Intl.NumberFormat(locale).format(status.remaining)} من ${new Intl.NumberFormat(locale).format(status.limit)} سؤال`)}</strong><span>{t("Resets at midnight UTC", "يتجدد عند منتصف الليل بتوقيت UTC")}</span></div>}
            </div>

            {status && !status.available && status.remaining > 0 && <div className="coach-service" role="status"><p>{t("Your coach is temporarily unavailable. Your allowance will be checked when you try again.", "المدرّب غير متاح مؤقتاً. سنراجع رصيدك عندما تحاول مجدداً.")}</p><button className="button secondary" type="button" onClick={() => { void refreshStatus(); }}>{t("Check availability", "تحقق من التوفر")}</button></div>}
            {chatLoading && <p className="coach-history-loading" role="status">{t("Opening your saved chat…", "جارٍ فتح محادثتك المحفوظة…")}</p>}
            {chatError && <div className="coach-history-waiting"><p className="form-error" role="alert">{t(chatError, "تعذّر فتح هذه المحادثة المحفوظة. حدّث محادثاتك وحاول مجدداً.")}</p><button className="button secondary" type="button" onClick={() => { if (selectedChatId) void fetchChat(selectedChatId, sequence.current, false, true); }}>{t("Refresh chat", "تحديث المحادثة")}</button></div>}

            <div className="coach-transcript" ref={transcript} tabIndex={0} role="log" aria-label={t("Conversation", "المحادثة")} aria-live="polite" aria-relevant="additions text" onScroll={event => {
              const element = event.currentTarget;
              const atLatest = element.scrollHeight - element.clientHeight - element.scrollTop <= 64;
              followLatest.current = atLatest; setShowLatest(!atLatest);
            }}>
              {messages.length === 0 && !chatLoading ? <div className="coach-welcome">
                <span className="coach-mark"><MessageCircle size={28} aria-hidden="true" /></span>
                <h2>{t("What would make today feel more manageable?", "ما الذي يجعل يومك أسهل؟")}</h2>
                <p>{t("Start with a question. Your coach knows only the tasks, calendar events and goals you have saved in Routinee.", "ابدأ بسؤال. يعرف المدرّب فقط المهام والمواعيد والأهداف التي حفظتها في Routinee.")}</p>
                <div className="coach-starters">{starters.map(([english, arabic]) => { const question = t(english, arabic); return <button type="button" key={english} disabled={blocked || pending} onClick={() => { setDraft(question); textarea.current?.focus(); }}>{question}<ArrowUp size={17} aria-hidden="true" /></button>; })}</div>
              </div> : messages.map((message, index) => <div className={`coach-message coach-message-${message.role}`} key={index}>
                <strong>{message.role === "user" ? t("You", "أنت") : t("AI coach", "المدرّب الذكي")}</strong>
                <div className="coach-message-body" dir="auto">{message.content}</div>
                {message.role === "user" && message.state === "failed" && <span className="coach-turn-state">{t("Not completed", "لم يكتمل الرد")}</span>}
                {message.role === "user" && message.state === "uncertain" && <span className="coach-turn-state">{t("Awaiting confirmation", "بانتظار التأكيد")}</span>}
                {message.plan && <div className="coach-plan-action"><button className="button secondary" type="button" onClick={() => reviewPlan(message.plan!)}>{t("Review plan", "مراجعة الخطة")}</button><span>{reviews[message.plan.id]?.state === "applied" ? t("Added to your planner", "أُضيفت إلى مخططك") : t("Nothing is added until you confirm.", "لن تُضاف أي مهمة قبل تأكيدك.")}</span></div>}
              </div>)}
              {pending && <p className="coach-thinking" role="status"><Sparkles size={16} aria-hidden="true" /> {t("Looking at your planner…", "جارٍ مراجعة مخططك…")}</p>}
            </div>
            {showLatest && <div className="coach-latest"><button className="button secondary" type="button" onClick={scrollToLatest}><ArrowDown size={16} aria-hidden="true" />{t("Latest message", "آخر رسالة")}</button></div>}

            {savedPending && <div className="coach-history-waiting" role="status"><p>{t("This saved question is still being prepared. Refresh this chat to check for its answer. No new question will be sent.", "لا يزال إعداد رد هذا السؤال المحفوظ جارياً. حدّث المحادثة للتحقق من الرد. لن يُرسل سؤال جديد.")}</p><button className="button secondary" type="button" disabled={chatLoading} onClick={() => { if (selectedChatId) void fetchChat(selectedChatId, sequence.current, false, true); }}><RefreshCw size={16} aria-hidden="true" />{t("Refresh chat", "تحديث المحادثة")}</button></div>}

            {context && <div className="coach-context"><CalendarDays size={16} aria-hidden="true" /><p>{t("Planner context:", "ملخص المخطط:")} <time dateTime={context.from}>{dateLabel(context.from, locale)}</time> {t("to", "إلى")} <time dateTime={context.to}>{dateLabel(context.to, locale)}</time> ({context.timezone}).{context.limited && <span> {t("Some planner details were omitted to keep the summary small.", "اختُصرت بعض التفاصيل ليبقى الملخص صغيراً.")}</span>}</p></div>}

            <div className="coach-composer-wrap">
              {(failure || failedQuestion) && <div className="coach-error"><p className="form-error" role="alert">{failure ? translate(failure) : t("This saved question did not finish. You can retry it when allowance is available.", "لم يكتمل رد هذا السؤال المحفوظ. يمكنك إعادة المحاولة عند توفر الرصيد.")}</p>{failedQuestion && <><button className="button secondary" type="button" disabled={pending || allowanceBlocked || chatLoading || !!savedPending} onClick={() => { void send(failedQuestion); }}><RefreshCw aria-hidden="true" /> {t("Retry question", "أعد إرسال السؤال")}</button><button className="button quiet" type="button" disabled={pending} onClick={() => { setDraft(failedQuestion.message); setFailure(""); setFailedQuestion(null); window.requestAnimationFrame(() => textarea.current?.focus()); }}>{t("Edit question", "تعديل السؤال")}</button></>}<button className="button quiet" type="button" onClick={() => { void refreshStatus(); }}>{t("Check allowance", "تحقق من الرصيد")}</button></div>}
              {status && status.remaining <= 0 && <p className="coach-exhausted" role="status">{t("You have used today’s coach allowance. Your allowance resets at midnight UTC.", "استخدمت رصيد المدرّب اليوم. يتجدد الرصيد عند منتصف الليل بتوقيت UTC.")}</p>}
              {turnCount >= 100 && <p className="coach-exhausted" role="status">{t("This chat has reached 100 questions. Start a new chat to continue; this history stays saved.", "وصلت هذه المحادثة إلى ١٠٠ سؤال. ابدأ محادثة جديدة للمتابعة؛ يبقى هذا السجل محفوظاً.")}</p>}
              {newChatAtLimit && <p className="coach-exhausted" role="status">{t("You have 50 saved chats. Delete one before saving another.", "لديك ٥٠ محادثة محفوظة. احذف واحدة قبل حفظ محادثة أخرى.")}</p>}
              <form className="coach-composer" ref={composer} onSubmit={submit}>
                <label htmlFor="coach-question">{t("Your question", "سؤالك")}</label>
                <textarea id="coach-question" ref={textarea} dir="auto" rows={3} maxLength={1500} value={draft} disabled={pending || blocked || !!failedQuestion}
                  onChange={event => setDraft(event.target.value)} placeholder={t("Tell me what you would like help with…", "ما الذي تحتاج مساعدة فيه؟")} aria-describedby="coach-composer-hint" />
                <div className="coach-composer-footer"><p id="coach-composer-hint">{t(`${draft.length}/1500 characters`, `${new Intl.NumberFormat(locale).format(draft.length)}/١٥٠٠ حرف`)} <span>{t("Enter adds a new line.", "اضغط Enter لإضافة سطر.")}</span></p><button className="button primary" type="submit" disabled={pending || blocked || !!failedQuestion || !draft.trim()}><ArrowUp aria-hidden="true" />{pending ? t("Thinking…", "جارٍ التفكير…") : t("Ask coach", "اسأل المدرّب")}</button></div>
              </form>
              <p className="coach-footnote">{t("Uses 14 past days and 30 days ahead in your saved timezone. Replies may be mistaken; check the details before making plans. Up to six recent messages are shared for follow-up questions; long replies may be shortened. The shared free allowance can run out before your daily limit.", "يستخدم آخر ١٤ يوماً و٣٠ يوماً قادمة بتوقيتك المحفوظ. قد يخطئ المدرّب؛ راجع التفاصيل قبل اعتماد خطتك. تُرسل آخر ست رسائل لمتابعة الحوار، وقد تُختصر الردود الطويلة. قد ينفد الرصيد المجاني المشترك قبل حدك اليومي.")}</p>
            </div>
          </section>
    {deleteChat && <Dialog title={t("Delete chat", "حذف المحادثة")} onClose={() => setDeleteChat(null)} dismissible={!chatBusy}><div className="coach-chat-delete"><p>{t("Delete this conversation and its messages? Tasks you already added from a plan will stay in your planner.", "هل تريد حذف هذه المحادثة ورسائلها؟ ستبقى المهام التي أضفتها من الخطة في مخططك.")}</p><p dir="auto"><strong>{deleteChat.title}</strong></p><div className="coach-plan-buttons"><button className="button secondary" type="button" disabled={chatBusy} onClick={() => setDeleteChat(null)}>{t("Cancel", "إلغاء")}</button><button className="button danger" type="button" disabled={chatBusy} onClick={() => { void mutateChat(deleteChat, true); }}>{chatBusy ? t("Deleting…", "جارٍ الحذف…") : t("Delete chat", "حذف المحادثة")}</button></div>{chatsError && <p className="form-error" role="alert">{t("Could not delete this chat. Try again.", "تعذّر حذف هذه المحادثة. حاول مجدداً.")}</p>}</div></Dialog>}
    {openPlan && review && <Dialog title={t("Review plan", "مراجعة الخطة")} onClose={() => setOpenPlanId(null)} dismissible={review.state !== "applying"}>
      <form className="form coach-plan-review" onSubmit={applyPlan}>
        <p>{t("Choose the tasks you want, edit their details, then confirm. These become normal non-repeating tasks in your saved timezone.", "اختر المهام التي تريدها وعدّل تفاصيلها ثم أكّد الإضافة. ستصبح مهام عادية دون تكرار بتوقيتك المحفوظ.")} <strong dir="ltr">{openPlan.timezone}</strong></p>
        {review.tasks.map((task, index) => <fieldset className="coach-plan-task" key={index} disabled={!!review.submitted}>
          <legend>{t(`Task ${index + 1}`, `المهمة ${new Intl.NumberFormat(locale).format(index + 1)}`)}</legend>
          <label className="coach-plan-select"><input type="checkbox" checked={task.selected} aria-label={t(`Add task ${index + 1}`, `إضافة المهمة ${new Intl.NumberFormat(locale).format(index + 1)}`)} onChange={event => editPlanTask(index, { selected: event.target.checked })} />{t("Include this task", "إضافة هذه المهمة")}</label>
          <label>{t("Title", "العنوان")}<input dir="auto" aria-label={t(`Title ${index + 1}`, `العنوان ${new Intl.NumberFormat(locale).format(index + 1)}`)} maxLength={140} value={task.title} disabled={!task.selected} required={task.selected} onChange={event => editPlanTask(index, { title: event.target.value })} /></label>
          <div className="coach-plan-fields">
            <label>{t("Date", "التاريخ")}<input type="date" lang="en-GB" dir="ltr" aria-label={t(`Date ${index + 1}`, `التاريخ ${new Intl.NumberFormat(locale).format(index + 1)}`)} min="1900-01-01" max={latestPlanDate(todayInZone(openPlan.timezone))} value={task.date} disabled={!task.selected} required={task.selected} onChange={event => editPlanTask(index, { date: event.target.value })} /></label>
            <label>{t("Deadline", "الموعد النهائي")}<input type="time" lang="en-GB" dir="ltr" aria-label={t(`Deadline ${index + 1}`, `الموعد النهائي ${new Intl.NumberFormat(locale).format(index + 1)}`)} step={60} value={task.end_time} disabled={!task.selected} required={task.selected} onChange={event => editPlanTask(index, { end_time: event.target.value })} /></label>
          </div>
        </fieldset>)}
        {review.error && <p className="form-error" role="alert">{review.error}</p>}
        {review.state === "applied" && <p className="coach-plan-success" role="status">{t(`${review.count} ${review.count === 1 ? "task" : "tasks"} added.`, `أُضيفت ${new Intl.NumberFormat(locale).format(review.count)} من المهام.`)}</p>}
        <div className="coach-plan-buttons">
          <button className="button secondary" type="button" disabled={review.state === "applying"} onClick={() => setOpenPlanId(null)}>{review.submitted ? t("Close", "إغلاق") : t("Cancel", "إلغاء")}</button>
          {review.state !== "applied" && <button className="button primary" type="submit" disabled={review.state === "applying" || (!review.submitted && !review.tasks.some(task => task.selected))}>{review.state === "applying" ? t("Adding tasks…", "جارٍ إضافة المهام…") : review.submitted ? t("Retry same plan", "إعادة محاولة الخطة نفسها") : t("Add selected tasks", "إضافة المهام المحددة")}</button>}
        </div>
        <p className="coach-plan-note">{t("Adding or retrying this plan does not use a coach question.", "إضافة هذه الخطة أو إعادة محاولتها لا تستهلك سؤالاً من رصيد المدرّب.")}</p>
      </form>
    </Dialog>}
  </div>;
}
