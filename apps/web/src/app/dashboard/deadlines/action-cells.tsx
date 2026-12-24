"use client";

import { Fragment, useSyncExternalStore, type ReactNode } from "react";

const PHONE = "(width < 40rem)";

function subscribe(onChange: () => void) {
  const phone = window.matchMedia(PHONE);
  phone.addEventListener("change", onChange);
  return () => phone.removeEventListener("change", onChange);
}

export function ActionCells({ reminder, actions }: { reminder: ReactNode; actions: ReactNode }) {
  const phone = useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches, () => false);
  const cells = [<Fragment key="reminder">{reminder}</Fragment>, <Fragment key="actions">{actions}</Fragment>];
  return phone ? cells.reverse() : cells;
}
