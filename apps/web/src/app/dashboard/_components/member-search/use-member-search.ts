import { useEffect, useState } from "react";

import {
  MEMBER_SEARCH_FAILED,
  MEMBER_SEARCH_PATH,
  parseMemberSearchAnswer,
  type MemberSearchAnswer,
} from "../../_lib/member-search-result";
import { postForJson } from "../member-message/post-for-json";

const TYPING_PAUSE_MS = 250;

async function readMembers(organizationId: string, query: string, signal: AbortSignal): Promise<MemberSearchAnswer> {
  try {
    return parseMemberSearchAnswer(await postForJson(MEMBER_SEARCH_PATH, { organizationId, query }, signal));
  } catch {
    return MEMBER_SEARCH_FAILED;
  }
}

export function useMemberSearch(organizationId: string, query: string, paymentsVersion: number) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ query: string; key: string; answer: MemberSearchAnswer } | null>(null);
  const key = `${attempt}:${paymentsVersion}:${query}`;

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const answer = await readMembers(organizationId, query, controller.signal);
      if (!controller.signal.aborted) setLoaded({ query, key, answer });
    }, TYPING_PAUSE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, organizationId, query]);

  return {
    answer: loaded?.query === query ? loaded.answer : null,
    loading: loaded?.key !== key,
    refresh: () => setAttempt((current) => current + 1),
  };
}
