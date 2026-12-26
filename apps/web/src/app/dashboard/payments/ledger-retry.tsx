"use client";

import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";

export function RetryLedger() {
  const router = useRouter();
  return <Button className="w-full sm:w-auto" size="operational" onClick={() => router.refresh()}>Réessayer</Button>;
}
