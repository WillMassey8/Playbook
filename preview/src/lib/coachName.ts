/** First name for "Coach {first name}" from Supabase user metadata (strips a leading "coach"). */
export function coachFirstName(meta: Record<string, unknown> | undefined | null): string | null {
  if (!meta) return null;
  const pick = [meta.first_name, meta.given_name, meta.full_name, meta.name]
    .find((v): v is string => typeof v === "string" && v.trim().length > 0);
  if (!pick) return null;
  const parts = pick.trim().replace(/^coach\s+/i, "").split(/\s+/);
  return parts[0] && parts[0].toLowerCase() !== "coach" ? parts[0] : null;
}
