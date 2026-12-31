import type { DefaultTexts, ReceiptWords } from "./texts.ts";

export const englishTexts: DefaultTexts = {
  welcome: "Welcome to {salle}, {prenom}! Your member code is {code}. Enjoy your training!",
  ending: "Hello {prenom}, your membership at {salle} ends on {date}. You can renew it on your next visit. Thank you!",
  comeback: "Hello {prenom}, your membership at {salle} ended on {date}. You can renew it on your next visit. Thank you!",
  unpaid: "Hello {prenom}, {montant} is still due for your membership at {salle}. You can pay on your next visit. Thank you!",
  receipt: "Hello {prenom}, here is your receipt from {salle}. Thank you!",
  closure: "Hello {prenom}, your membership at {salle} has been extended to {date} because the gym was closed. Thank you for your understanding!",
};

export const englishReceipt: ReceiptWords = {
  title: "Payment receipt",
  freeTitle: "Registration receipt",
  member: "Member",
  plan: "Plan",
  period: "Period",
  membershipEnds: "Membership ends",
  renewalFrom: "Renewal from",
  amount: "Amount",
  normalPrice: "Normal price",
  reduction: "Discount",
  supplement: "Extra charge",
  receipt: "Receipt",
  free: "Free plan",
  recorded: "Paid on",
  recordedFree: "Recorded on",
  exempt: "Exempt",
  cancelled: "Payment cancelled",
  months: (count) => count === 1 ? "month" : "months",
  separator: ": ",
};

export const insuranceEnglish = {
  insurance: "Insurance",
  membership: "Membership",
  notCollected: "Not collected in this receipt",
  lifetime: "lifetime",
  reminder: (name: string, date: string | null) => `Hello ${name}, ${date ? `your insurance is due or expired on ${date}.` : "your insurance has not been recorded yet."} Please visit reception to arrange payment.`,
};

export const receiptSnapshotEnglish = { namesCopiedOn: 'Names copied on', collector: 'Collected by' };

export const detailedReceiptEnglish = { cancelled: "Cancelled", replacement: "Replacement receipt", collector: "Collected by", free: "Free membership", copied: "Names copied on" };
