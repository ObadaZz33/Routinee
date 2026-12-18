import { rpc } from "@/lib/supabase";

export type ProStatus = { is_owner: boolean; is_pro: boolean; pro_until: string | null };

export type ProCode = {
  id: string;
  hint: string;
  label: string;
  created_at: string;
  redeemed_at: string | null;
  revoked_at: string | null;
};

export type GeneratedProCode = {
  id: string;
  code: string;
  hint: string;
  label: string;
  created_at: string;
};

export type ProRedemption = {
  ok: boolean;
  message: string;
  pro_until?: string;
};

export function loadProStatus() { return rpc<ProStatus>("pro_status"); }

export function loadProCodes() {
  return rpc<ProCode[]>("pro_codes");
}

export function generateProCodes(count: number, label: string) {
  if (!Number.isInteger(count) || count < 1 || count > 50) {
    throw new Error("Choose between 1 and 50 codes.");
  }
  return rpc<GeneratedProCode[]>("pro_generate_codes", { p_count: count, p_label: label.trim() });
}

export function revokeProCode(id: string) {
  return rpc<void>("pro_revoke_code", { p_id: id });
}

export function redeemProCode(code: string) {
  return rpc<ProRedemption>("pro_redeem", { p_code: code.trim() });
}
