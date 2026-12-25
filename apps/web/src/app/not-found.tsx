import Link from "next/link";

import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-svh max-w-lg flex-col items-start justify-center gap-4 px-6 py-12">
      <p className="font-semibold">Gymtrack</p>
      <h1 className="text-2xl font-semibold">Page introuvable</h1>
      <Button asChild><Link href="/">Retour à l’accueil</Link></Button>
    </main>
  );
}
