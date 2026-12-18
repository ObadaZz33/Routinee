export type Language = "en" | "ar";

export const languagePreferenceKey = "routinee-language-v1";

export function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "ar";
}
