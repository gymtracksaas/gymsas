import { useEffect, useState } from "react";
import type { SavedText } from "./message-templates";
import { postForJson } from "./post-for-json";
import { MESSAGE_TEXTS_PATH, parseSavedTextsOutcome, type SavedTextsOutcome } from "./saved-texts";
import { CHECK_TIMEOUT_MS } from "./window-flow";

export type SavedTextsRead = {
  status: "loading" | "ready" | "failed" | "retrying";
  items: SavedText[];
  retry: () => void;
};

async function readSavedTexts(organizationId: string, signal: AbortSignal): Promise<SavedTextsOutcome> {
  try {
    return parseSavedTextsOutcome(await postForJson(MESSAGE_TEXTS_PATH, { organizationId }, signal));
  } catch {
    return { result: "unavailable" };
  }
}

export function useSavedTexts(organizationId: string): SavedTextsRead {
  const [attempt, setAttempt] = useState(1);
  const [read, setRead] = useState<{ attempt: number; outcome: SavedTextsOutcome } | null>(null);

  useEffect(() => {
    let left = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    void readSavedTexts(organizationId, controller.signal).then((outcome) => {
      clearTimeout(timer);
      if (!left) setRead({ attempt, outcome });
    });
    return () => {
      left = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [attempt, organizationId]);

  const retry = () => setAttempt((count) => count + 1);
  if (!read) return { status: "loading", items: [], retry };
  if (read.outcome.result === "ready") return { status: "ready", items: read.outcome.items, retry };
  return { status: read.attempt === attempt ? "failed" : "retrying", items: [], retry };
}
