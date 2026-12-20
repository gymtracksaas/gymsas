import type { Metadata } from "next";
import Link from "next/link";

import { DEMO_REQUEST_PAGE_COPY } from "@/lib/ui/demo-request.ts";
import BookDemoForm from "./book-demo-form";

export const metadata: Metadata = {
  title: "Demander une démo · Gymtrack",
  description:
    "Présentez votre salle à l’équipe Gymtrack. Nous examinons votre demande et vous recontactons.",
};

/** One focus treatment for every control on the page. */
const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

const NAV_LINK = `inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium text-foreground transition hover:bg-foreground/5 ${FOCUS}`;

/**
 * Public "Demander une démo" page.
 *
 * Presentation only: the request fields, consent copy, client validation and
 * submission contract live in `./book-demo-form` and the existing relay. This
 * page owns the French framing and reuses the dark/emerald application shell
 * used by the other public screens, so a visitor arriving from the homepage
 * sees one visual system.
 */
export default function BookDemoPage() {
  return (
    <div
      className="flex min-h-screen flex-col bg-background text-foreground"
      id="top"
      lang="fr"
    >
      <a
        className={`sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-full focus:bg-primary focus:px-5 focus:text-sm focus:font-semibold focus:text-primary-foreground ${FOCUS}`}
        href="#contenu"
      >
        Aller au contenu
      </a>

      <header className="border-b border-border">
        <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Link
            className={`inline-flex items-baseline rounded-lg text-xl font-semibold tracking-tight ${FOCUS}`}
            href="/"
            aria-label="Gymtrack, accueil"
          >
            Gymtrack<span className="text-primary" aria-hidden="true">.</span>
          </Link>
          <nav className="flex items-center gap-1" aria-label="Navigation">
            <Link className={NAV_LINK} href="/">
              Accueil
            </Link>
            <Link className={NAV_LINK} href="/login" prefetch={false}>
              Se connecter
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex-1 px-4 py-10 sm:px-6 sm:py-14" id="contenu">
        <div className="mx-auto w-full max-w-2xl">
          <section aria-labelledby="demo-title">
            <div className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className="h-px w-8 shrink-0 bg-primary"
              />
              <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
                {DEMO_REQUEST_PAGE_COPY.eyebrow}
              </p>
            </div>
            <h1
              className="mt-4 text-balance text-3xl font-semibold tracking-tight break-words sm:text-4xl"
              id="demo-title"
            >
              {DEMO_REQUEST_PAGE_COPY.title}
            </h1>
            <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-muted-foreground sm:text-base">
              {DEMO_REQUEST_PAGE_COPY.lead}
            </p>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
              {DEMO_REQUEST_PAGE_COPY.note}
            </p>
          </section>

          <section
            aria-label="Formulaire de demande de démo"
            className="mt-8 rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl shadow-black/20 sm:p-7"
          >
            <BookDemoForm />
          </section>
        </div>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-3 px-4 py-6 sm:px-6">
          <p className="text-sm text-muted-foreground">
            Gestion de salles de sport au Maroc.
          </p>
          <div className="flex flex-wrap items-center gap-1">
            <Link className={NAV_LINK} href="/">
              Retour à l’accueil
            </Link>
            <Link className={NAV_LINK} href="/login" prefetch={false}>
              Se connecter
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
