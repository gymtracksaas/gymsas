"use client";

import { Button } from "@/components/ui/button";
import { useSyncExternalStore } from "react";
import { Moon, Sun } from "lucide-react";


const STORAGE_KEY = "gymtrack-theme";
const CHANGE_EVENT = "gymtrack-theme-change";

function applyTheme(theme: string) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) {
      applyTheme(event.newValue === "light" ? "light" : "dark");
    }
  };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

function currentTheme() {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function selectTheme(theme: string) {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {}
  applyTheme(theme);
}

const LABELS = {
  fr: { light: "Mode clair", dark: "Mode sombre" },
  en: { light: "Light mode", dark: "Dark mode" },
} as const;

export function ThemeSwitch({ locale = "fr" }: { locale?: keyof typeof LABELS }) {
  const theme = useSyncExternalStore(subscribe, currentTheme, () => "dark");
  const light = theme === "dark";
  const Icon = light ? Sun : Moon;
  const label = LABELS[locale][light ? "light" : "dark"];
  return (
    <Button variant="unstyled"
      aria-label={label}
      title={label}
      className="group inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      onClick={() => selectTheme(light ? "light" : "dark")}
      type="button"
    >
      <span className="inline-flex size-8 items-center justify-center rounded-full transition-colors group-hover:bg-foreground/5">
        <Icon aria-hidden="true" className="size-4 motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-75 motion-safe:duration-150" strokeWidth={1.8} />
      </span>
    </Button>
  );
}
