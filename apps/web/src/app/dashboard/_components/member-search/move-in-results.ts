import type { KeyboardEvent } from "react";

export function moveInResults(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const area = event.currentTarget;
  const target = event.target as HTMLElement;
  const search = area.querySelector<HTMLInputElement>('input[type="search"]');
  if (!area.contains(target) || (target instanceof HTMLInputElement && target !== search)) return;
  const choices = [...area.querySelectorAll<HTMLElement>("[data-search-choice]")];
  if (choices.length === 0) return;
  event.preventDefault();
  const current = choices.findIndex((choice) => choice.contains(target));
  const next = current + (event.key === "ArrowDown" ? 1 : -1);
  if (next < 0) search?.focus();
  else choices[Math.min(next, choices.length - 1)]?.querySelector<HTMLElement>("a[href], button:not(:disabled)")?.focus();
}
