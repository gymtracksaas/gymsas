export const answerLabels = {
  will_pay: "Va payer",
  returns_soon: "Revient bientôt",
  not_returning: "Ne revient pas",
} as const;
export const reasonLabels = {
  price: "Prix",
  moved: "Déménagement",
  no_time: "Manque de temps",
  other_gym: "Autre salle",
  personal: "Personnel",
  other: "Autre",
} as const;
export type Answer = keyof typeof answerLabels;
export type Reason = keyof typeof reasonLabels;
export type LastAnswer = {
  answer: Answer;
  actorName: string;
  createdAt: string;
};
export type AnswerRow = LastAnswer & {
  id: string;
  reason: Reason | null;
  note: string | null;
  state: "recorded" | "pending" | "dismissed" | "departed";
};
export type AnswersPage = {
  items: AnswerRow[];
  canArchive: boolean;
  canResolve: boolean;
  hasMore: boolean;
};
export function parseLastAnswer(value: unknown): LastAnswer | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") throw new Error("Invalid answer");
  const { answer, actorName, createdAt } = value as Record<string, unknown>;
  if (
    typeof answer !== "string" ||
    !Object.hasOwn(answerLabels, answer) ||
    typeof actorName !== "string" ||
    typeof createdAt !== "string" ||
    !Number.isFinite(Date.parse(createdAt))
  )
    throw new Error("Invalid answer");
  return { answer: answer as Answer, actorName, createdAt };
}
export function parseAnswers(value: unknown): AnswersPage {
  if (!value || typeof value !== "object") throw new Error("Invalid history");
  const { items, canArchive, canResolve, hasMore } = value as Record<
    string,
    unknown
  >;
  if (
    !Array.isArray(items) ||
    typeof canArchive !== "boolean" ||
    typeof canResolve !== "boolean"
  )
    throw new Error("Invalid history");
  return {
    canArchive,
    canResolve,
    hasMore: hasMore === true,
    items: items.map((item) => {
      const last = parseLastAnswer(item);
      const { id, reason, note, state } = item as Record<string, unknown>;
      if (
        !last ||
        typeof id !== "string" ||
        !(
          reason === null ||
          (typeof reason === "string" && Object.hasOwn(reasonLabels, reason))
        ) ||
        !(note === null || typeof note === "string") ||
        !["recorded", "pending", "dismissed", "departed"].includes(
          String(state),
        )
      )
        throw new Error("Invalid history item");
      return {
        ...last,
        id,
        reason: reason as Reason | null,
        note: note as string | null,
        state: state as AnswerRow["state"],
      };
    }),
  };
}
export function parseAnswerState(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !["recorded", "pending", "dismissed", "departed"].includes(
      String((value as { state?: unknown }).state),
    )
  )
    throw new Error("Invalid answer result");
  return { state: (value as { state: AnswerRow["state"] }).state };
}
