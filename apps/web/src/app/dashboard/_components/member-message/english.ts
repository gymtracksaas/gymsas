import type { ReceiptWords, ReminderTexts } from "./texts.ts";

export const englishTexts: ReminderTexts = {
  ending: ({ name, gym, date }) => `Hello ${name}, your membership at ${gym} ends on ${date}. You can renew it on your next visit. Thank you!`,
  ended: ({ name, gym, date }) => `Hello ${name}, your membership at ${gym} ended on ${date}. You can renew it on your next visit. Thank you!`,
  payment: ({ name, gym, amount }) => `Hello ${name}, ${amount} is still due for your membership at ${gym}. You can pay on your next visit. Thank you!`,
  receipt: ({ name, gym }) => `Hello ${name}, here is your receipt from ${gym}. Thank you!`,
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
  receipt: "Receipt",
  free: "Free plan",
  recorded: "Paid on",
  recordedFree: "Recorded on",
  exempt: "Exempt",
  cancelled: "Payment cancelled",
  months: (count) => count === 1 ? "month" : "months",
  separator: ": ",
};
