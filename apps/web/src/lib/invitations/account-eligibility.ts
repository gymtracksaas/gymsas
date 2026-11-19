export type InvitationAccountStatus = "eligible" | "invalid" | "unavailable";

export async function checkInvitationAccount(
  token: string,
  email: string,
  fetcher: typeof fetch = fetch,
): Promise<InvitationAccountStatus> {
  try {
    const response = await fetcher("/invite/account/eligibility", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, email }),
      cache: "no-store",
    });
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "status" in body) {
      if (response.ok && body.status === "eligible") return "eligible";
      if ((response.ok || response.status === 400) && body.status === "invalid") return "invalid";
    }
  } catch { /* Retryable: do not consume or discard the invitation on outage. */ }
  return "unavailable";
}
