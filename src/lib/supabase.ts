import { createClient } from "@supabase/supabase-js";
import { rpcSaveKey, savingRpc, trackSave } from "./save-feedback";

const url = process.env.NEXT_PUBLIC_SUPABASE_SAME_ORIGIN === "true" && typeof window !== "undefined"
  ? new URL("/api/backend", window.location.origin).href
  : process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

export const supabase = url && key ? createClient(url, key) : null;

export async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const perform = async () => {
    const { data, error } = await supabase!.rpc(name, args);
    if (error) throw new Error(error.message);
    return data as T;
  };
  return savingRpc.has(name) || name === "board_invite" && args.p_action !== "get"
    ? trackSave(await rpcSaveKey(name, args), perform) : perform();
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Try again in a moment.";
}
