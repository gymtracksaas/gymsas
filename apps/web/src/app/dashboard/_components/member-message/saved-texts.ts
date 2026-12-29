import { createResponseReaders } from "../../deadlines/response-fields.ts";
import { exactly, identifier, nullable, oneOf, parseRefusedOutcome, type RefusedOutcome } from "./check.ts";
import { messageKeys, type SavedText } from "./message-templates.ts";
import { messageLanguages } from "./texts.ts";

export const MESSAGE_TEXTS_PATH = "/dashboard/deadlines/message-texts";

const languages = messageLanguages.map(({ key }) => key);
const MAX_TEXTS = messageKeys.length * languages.length;

export type SavedTextsOutcome = { result: "ready"; items: SavedText[] } | RefusedOutcome;

const { record, string } = createResponseReaders({
  record: () => new Error("Invalid message text"),
  field: () => new Error("Invalid message text field"),
  date: () => new Error("Invalid message text date"),
});

function filled(value: unknown): string {
  const text = string(value);
  if (!text.trim()) throw new Error("Empty message text");
  return text;
}

export function parseSavedText(value: unknown): SavedText {
  const row = record(value);
  exactly(row, ["message", "language", "body", "closing"]);
  const message = oneOf(row.message, messageKeys);
  const closing = nullable(row.closing, filled);
  if (closing !== null && message !== "receipt") throw new Error("Unexpected message ending");
  return { message, language: oneOf(row.language, languages), body: filled(row.body), closing };
}

export function parseSavedTexts(value: unknown): SavedText[] {
  const row = record(value);
  exactly(row, ["items"]);
  if (!Array.isArray(row.items) || row.items.length > MAX_TEXTS) throw new Error("Invalid message texts");
  const items = row.items.map(parseSavedText);
  if (new Set(items.map(({ message, language }) => `${message}:${language}`)).size !== items.length) throw new Error("Repeated message text");
  return items;
}

export function parseSavedTextsRequest(value: unknown): { organizationId: string } | null {
  try {
    const row = record(value);
    exactly(row, ["organizationId"]);
    return { organizationId: identifier(row.organizationId) };
  } catch {
    return null;
  }
}

export function parseSavedTextsOutcome(value: unknown): SavedTextsOutcome {
  const refused = parseRefusedOutcome(value);
  if (refused) return refused;
  const { result, ...texts } = record(value);
  return { result: oneOf(result, ["ready"]), items: parseSavedTexts(texts) };
}
