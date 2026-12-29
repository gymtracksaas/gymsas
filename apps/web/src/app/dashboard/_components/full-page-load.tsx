"use client";

import { useEffect } from "react";

export function FullPageLoad() {
  useEffect(() => {
    window.location.replace(window.location.href);
  }, []);
  return null;
}
