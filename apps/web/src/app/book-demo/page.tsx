import type { Metadata } from "next";
import Link from "next/link";

import { DEMO_REQUEST_PAGE_COPY } from "@/lib/ui/demo-request.ts";
import BookDemoForm from "./book-demo-form";
import styles from "./book-demo.module.css";

export const metadata: Metadata = {
  title: "Demander une démo · Gymtrack",
  description:
    "Présentez votre salle à l’équipe Gymtrack. Nous examinons votre demande et vous recontactons.",
};

export default function BookDemoPage() {
  return (
    <div className={styles.page} id="top" lang="fr">
      <a className={styles.skip} href="#contenu">
        Aller au contenu
      </a>

      <header className={styles.header}>
        <div className={styles.wrap}>
          <div className={styles.headerRow}>
            <Link className={styles.brand} href="/" aria-label="Gymtrack, accueil">
              Gymtrack<span className={styles.dot} aria-hidden="true">.</span>
            </Link>
            <nav className={styles.nav} aria-label="Navigation">
              <Link className={styles.navLink} href="/">
                Accueil
              </Link>
              <Link className={styles.navLink} href="/login">
                Se connecter
              </Link>
            </nav>
          </div>
        </div>
      </header>

      <main className={styles.main} id="contenu">
        <div className={styles.wrap}>
          <section className={styles.hero} aria-labelledby="demo-title">
            <p className={styles.eyebrow}>{DEMO_REQUEST_PAGE_COPY.eyebrow}</p>
            <h1 className={styles.title} id="demo-title">
              {DEMO_REQUEST_PAGE_COPY.title}
            </h1>
            <p className={styles.lead}>{DEMO_REQUEST_PAGE_COPY.lead}</p>
            <p className={styles.note}>{DEMO_REQUEST_PAGE_COPY.note}</p>
          </section>

          <section className={styles.card} aria-label="Formulaire de demande de démo">
            <BookDemoForm />
          </section>
        </div>
      </main>

      <footer className={styles.footer}>
        <div className={styles.wrap}>
          <div className={styles.footerRow}>
            <p className={styles.footerText}>Gestion de salles de sport au Maroc.</p>
            <div className={styles.footerLinks}>
              <Link className={styles.navLink} href="/">
                Retour à l’accueil
              </Link>
              <Link className={styles.navLink} href="/login">
                Se connecter
              </Link>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
