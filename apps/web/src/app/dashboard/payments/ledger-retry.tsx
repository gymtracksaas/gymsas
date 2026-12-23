"use client";

import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";

export function RetryLedger() {
  const router = useRouter();
  return <Button onClick={() => router.refresh()}>Réessayer</Button>;
}
