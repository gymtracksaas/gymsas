export const RECOVERY_SECRET_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
export const RECOVERY_CONFIRMATION_MESSAGE =
  "Si un compte existe pour cette adresse, nous avons envoyé un lien pour choisir un nouveau mot de passe. Vérifiez aussi vos courriers indésirables.";
export const RECOVERY_LIMIT_MESSAGE = "Trop de tentatives. Réessayez plus tard.";
export const PASSWORD_RULE_HINT = "De 8 à 72 caractères.";

const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 72;

let typedEmail = "";

export function rememberRecoveryEmail(email: string): void {
  typedEmail = email.trim();
}

export function rememberedRecoveryEmail(): string {
  return typedEmail;
}

export function newPasswordProblem(password: string, confirmation: string): string | null {
  if (
    password.length < PASSWORD_MIN_LENGTH ||
    password.length > PASSWORD_MAX_LENGTH ||
    password.trim().length === 0
  ) {
    return "Utilisez de 8 à 72 caractères.";
  }
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_LENGTH) {
    return "Ce mot de passe est trop long. Utilisez moins de lettres accentuées ou de symboles.";
  }
  return password === confirmation ? null : "Les deux mots de passe sont différents.";
}

export type RecoveryRequestOutcome = "sent" | "limited" | "invalid" | "unavailable";

export type RecoveryCompletionOutcome =
  | "changed"
  | "invalid_link"
  | "same_password"
  | "not_changed"
  | "rejected_password"
  | "limited"
  | "unavailable"
  | "unknown";

export type RecoveryReply = { readonly status: number; readonly data: unknown };

function field(data: unknown, name: "status" | "code"): string | null {
  if (typeof data !== "object" || data === null) return null;
  const value: unknown = Reflect.get(data, name);
  return typeof value === "string" ? value : null;
}

export function recoveryRequestOutcome({ status }: RecoveryReply): RecoveryRequestOutcome {
  if (status === 202) return "sent";
  if (status === 429) return "limited";
  return status === 400 ? "invalid" : "unavailable";
}

export function recoveryCompletionOutcome({
  status,
  data,
}: RecoveryReply): RecoveryCompletionOutcome {
  if (status === 200 && field(data, "status") === "changed") return "changed";
  switch (field(data, "code")) {
    case "LINK_INVALID":
      return "invalid_link";
    case "SAME_PASSWORD":
      return "same_password";
    case "PASSWORD_NOT_CHANGED":
      return "not_changed";
    case "PASSWORD_POLICY_REJECTED":
      return "rejected_password";
    case "RATE_LIMITED":
      return "limited";
    case "SERVICE_UNAVAILABLE":
      return "unavailable";
    default:
      return "unknown";
  }
}

export async function postPasswordRecovery(
  path: "/forgot-password/submit" | "/reset-password/submit",
  body: Record<string, string>,
  fetcher: typeof fetch = fetch,
): Promise<RecoveryReply> {
  try {
    const response = await fetcher(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const data: unknown = await response.json();
    return { status: response.status, data };
  } catch {
    return { status: 0, data: null };
  }
}
