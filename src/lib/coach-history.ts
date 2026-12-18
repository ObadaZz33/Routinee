import { cleanPlanTasks, type PlanTask } from "./coach-plan.js";

export type CoachContext = { from: string; to: string; timezone: string; limited: boolean };
export type CoachReply = { reply: string; remaining: number; resets_at: string; context: CoachContext; plan?: { id: string; tasks: PlanTask[] }; conversation_id?: string; request_id?: string };
export type CoachPlan = { id: string; tasks: PlanTask[]; timezone: string; appliedCount?: number | null };
export type CoachMessage = { role: "user" | "assistant"; content: string; plan?: CoachPlan; turnId?: string; state?: "pending" | "complete" | "failed" | "uncertain" };
export type CoachChatSummary = { id: string; title: string; pinned: boolean; created_at: string; updated_at: string; turn_count: number };
export type CoachSavedTurn = { id: string; question: string; state: "pending" | "complete" | "failed"; result: CoachReply | null; created_at: string; applied_count: number | null };
export type CoachSavedChat = Omit<CoachChatSummary, "turn_count"> & { turns: CoachSavedTurn[]; limit: number };

export function coachPlan(result: CoachReply, appliedCount: number | null = null): CoachPlan | undefined {
  const tasks = cleanPlanTasks(result.plan?.tasks);
  return result.plan && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(result.plan.id) && tasks.length
    ? { id: result.plan.id, tasks, timezone: result.context.timezone, appliedCount } : undefined;
}

export function hydrateCoachChat(chat: Pick<CoachSavedChat, "turns">) {
  const messages: CoachMessage[] = [];
  let context: CoachContext | null = null;
  for (const turn of chat.turns) {
    messages.push({ role: "user", content: turn.question, turnId: turn.id, state: turn.state });
    if (turn.state === "complete" && turn.result) {
      const plan = coachPlan(turn.result, turn.applied_count);
      messages.push({ role: "assistant", content: turn.result.reply, turnId: turn.id, state: "complete", ...(plan ? { plan } : {}) });
      context = turn.result.context;
    }
  }
  const last = chat.turns.at(-1);
  return { messages, context, pendingTurn: last?.state === "pending" ? last.id : null, failedTurn: last?.state === "failed" ? last : null };
}

export function boundedCoachHistory(messages: CoachMessage[], fields: Record<string, unknown>) {
  const history = messages.filter(message => !message.state || message.state === "complete").slice(-6).map(entry => ({ role: entry.role, content: entry.content.slice(0, 6000) }));
  const encoder = new TextEncoder();
  while (history.length && encoder.encode(JSON.stringify({ ...fields, history })).byteLength > 32768) history.shift();
  return history;
}

export function sortCoachChats(chats: CoachChatSummary[]) {
  return [...chats].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at.localeCompare(a.updated_at));
}
