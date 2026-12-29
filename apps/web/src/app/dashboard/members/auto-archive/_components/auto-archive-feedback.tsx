"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

type FeedbackTone = "status" | "alert";
type Announce = (message: string, tone?: FeedbackTone) => void;

const FeedbackContext = createContext<Announce>(() => undefined);

export function useAutoArchiveFeedback(): Announce {
  return useContext(FeedbackContext);
}

export function AutoArchiveFeedback({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<{ message: string; tone: FeedbackTone }>({ message: "", tone: "status" });
  const target = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (notice.message) target.current?.focus();
  }, [notice]);
  return (
    <FeedbackContext.Provider value={(message, tone = "status") => setNotice({ message, tone })}>
      {children}
      <p
        aria-live="polite"
        className={`text-sm leading-relaxed break-words outline-none empty:sr-only ${notice.tone === "alert" ? "text-danger-foreground" : "text-muted-foreground"}`}
        ref={target}
        role={notice.tone === "alert" ? "alert" : "status"}
        tabIndex={-1}
      >
        {notice.message}
      </p>
    </FeedbackContext.Provider>
  );
}
