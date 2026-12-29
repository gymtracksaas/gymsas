import { MOROCCO_TIME_ZONE } from "../../../lib/format.ts";
import { composedMessage, detailValues, fillText, normalizedText, type MessageKey, type MessageText } from "../_components/member-message/message-templates.ts";
import type { MessageLanguage } from "../_components/member-message/texts.ts";
import { receiptText, type ReceiptSummary } from "../deadlines/receipt.ts";

const SAMPLE_END = "2026-12-31";
const SAMPLE_AMOUNT = "20000";

function sampleReceipt(gym: string): ReceiptSummary {
  return {
    membershipId: "102",
    paymentId: "102",
    exempt: false,
    member: { id: "102", fullName: "Fatima Exemple", firstName: "Fatima", lastName: "Exemple", phone: null, memberCode: "102", memberNumber: "GT-000102" },
    site: { id: "102", name: gym },
    plan: { id: "102", name: "Mensuel", durationMonths: 1 },
    startDate: "2026-12-01",
    endDate: SAMPLE_END,
    nextPaymentDate: "2027-01-01",
    amountMinor: SAMPLE_AMOUNT,
    currency: "MAD",
    recordedAt: "2026-12-01T09:00:00.000Z",
  };
}

export function sampleMessage(gym: string, message: MessageKey, language: MessageLanguage, { body, closing }: MessageText): string {
  const values = detailValues({ amountMinor: SAMPLE_AMOUNT, endDate: SAMPLE_END, firstName: "Fatima", gym, memberCode: "102" });
  return composedMessage(
    fillText(normalizedText(body), values).text,
    message === "receipt" ? receiptText(sampleReceipt(gym), MOROCCO_TIME_ZONE, "registration", { language }) : "",
    closing === null ? "" : fillText(normalizedText(closing), values).text,
  );
}
