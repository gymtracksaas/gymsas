import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Banknote, BellRing, Building2, ShieldCheck, Users } from "lucide-react";
import styles from "./page.module.css";
import { ThemeSwitch } from "@/components/theme-switch";
import { TRIAL_REQUEST_LABEL, TRIAL_REQUEST_PATH } from "@/lib/ui/demo-request.ts";
import { HomePreviewBoard } from "./_components/home-preview-board";

export const metadata: Metadata = {
  title: "Gymtrack, la gestion de votre salle de sport au Maroc",
  description:
    "Gymtrack aide les gérants de salles de sport au Maroc à suivre leurs adhérents, enregistrer les paiements en MAD et préparer les relances.",
};

export default function Home() {
  return (
    <div className={styles.homePage} id="top" lang="fr">
      <a className={styles.skip} href="#contenu">Aller au contenu</a>

      <header className={styles.top}>
        <div className={styles.wrap}>
          <div className={styles.pill}>
            <a className={styles.brand} href="#top" aria-label="Gymtrack, haut de page">
              Gymtrack<span className={styles.dot} aria-hidden="true">.</span>
            </a>
            <nav className={styles.nav} aria-label="Sections de la page">
              <a href="#apercu">Aperçu</a>
              <a href="#avantages">Avantages</a>
              <a href="#fonctionnement">Fonctionnement</a>
            </nav>
            <div className={styles.actions}>
              <ThemeSwitch />
              <Link className={`${styles.btn} ${styles["btn-dark"]} ${styles["btn-nav"]}`} href={TRIAL_REQUEST_PATH}>
                Essai gratuit de 14 jours
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </header>

      <main id="contenu">
        <div className={styles.hero}>
          <div className={styles.wrap}>
            <div className={styles["hero-grid"]}>
              <div>
                <h1>
                  <span>Votre salle,</span> <span>sous contrôle.</span>
                </h1>
              </div>
              <div className={styles["hero-body"]}>
                <p className={styles.lead}>
                  Suivez vos adhérents, enregistrez les paiements en MAD et préparez vos relances, au même endroit.
                </p>
                <div className={styles.cta}>
                  <Link className={`${styles.btn} ${styles["btn-dark"]}`} href={TRIAL_REQUEST_PATH}>
                    {TRIAL_REQUEST_LABEL}
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </Link>
                  <Link className={`${styles.btn} ${styles["btn-white"]}`} href="/login" prefetch={false}>
                    Se connecter
                  </Link>
                </div>
                <ul className={styles.facts} role="list">
                  <li>
                    <Building2 className="size-4" aria-hidden="true" />
                    Multi-sites
                  </li>
                  <li>
                    <Banknote className="size-4" aria-hidden="true" />
                    Encaissements en MAD
                  </li>
                  <li>
                    <ShieldCheck className="size-4" aria-hidden="true" />
                    Accès par rôle
                  </li>
                </ul>
              </div>
            </div>

            <div className={styles["board-stage"]}>
              <HomePreviewBoard />
            </div>
          </div>
        </div>

        <section className={styles.jobs} id="avantages" aria-labelledby="jobs-titre">
          <div className={styles.wrap}>
            <div className={styles["section-head"]}>
              <h2 className={styles.h2} id="jobs-titre">
                Trois tâches du quotidien, au même endroit.
              </h2>
              <p className={styles["section-lead"]}>
                Conçu pour la réception d’une salle de sport : chaque information critique se lit en un coup d’œil, sans tableurs dispersés.
              </p>
            </div>

            <div className={styles.bento}>
              <article className={`${styles["bento-card"]} ${styles["bento-wide"]}`}>
                <div className={styles["bento-copy"]}>
                  <span className={styles["bento-icon"]} aria-hidden="true">
                    <Users className="size-5" />
                  </span>
                  <h3>Adhérents</h3>
                  <p>
                    Sachez qui est à jour, qui doit renouveler et qui a dépassé son échéance. Chaque adhérent a un statut clair dans la liste, filtrable par site.
                  </p>
                </div>
                <ul className={`${styles.specimen} ${styles.legend}`} role="list">
                  <li>
                    <span className={`${styles.badge} ${styles.actif}`}>Actif</span>
                    <span>Abonnement en cours.</span>
                  </li>
                  <li>
                    <span className={`${styles.badge} ${styles.renouv}`}>À renouveler</span>
                    <span>Échéance proche dans les 7 jours.</span>
                  </li>
                  <li>
                    <span className={`${styles.badge} ${styles.retard}`}>En retard</span>
                    <span>Échéance dépassée, encaissement attendu.</span>
                  </li>
                </ul>
              </article>

              <article className={styles["bento-card"]}>
                <div className={styles["bento-copy"]}>
                  <span className={styles["bento-icon"]} aria-hidden="true">
                    <Banknote className="size-5" />
                  </span>
                  <h3>Paiements</h3>
                  <p>
                    Enregistrez manuellement chaque paiement en MAD dès que vous le recevez, puis retrouvez le total enregistré par site.
                  </p>
                </div>
                <div
                  className={`${styles.specimen} ${styles.slip}`}
                  role="group"
                  aria-label="Exemple fictif de paiement enregistré manuellement"
                >
                  <div className={styles["slip-head"]}>
                    <p className={styles["slip-title"]}>Reçu d’encaissement</p>
                    <span className={styles.fake}>Exemple fictif</span>
                  </div>
                  <dl>
                    <div><dt>Adhérent</dt><dd>Salma E.</dd></div>
                    <div><dt>Formule</dt><dd>Trimestriel</dd></div>
                    <div><dt>Date</dt><dd>12 juin 2025</dd></div>
                    <div className={styles.sum}><dt>Montant</dt><dd>800 MAD</dd></div>
                  </dl>
                </div>
              </article>

              <article className={styles["bento-card"]}>
                <div className={styles["bento-copy"]}>
                  <span className={styles["bento-icon"]} aria-hidden="true">
                    <BellRing className="size-5" />
                  </span>
                  <h3>Relances</h3>
                  <p>
                    Repérez les abonnements qui arrivent à échéance ou qui sont dépassés, puis relancez vos adhérents au bon moment.
                  </p>
                </div>
                <figure className={`${styles.specimen} ${styles.msg}`}>
                  <figcaption className={styles["msg-head"]}>
                    <span>Salma E. · Échéance dans 3 jours</span>
                    <span className={styles.fake}>Exemple fictif</span>
                  </figcaption>
                  <blockquote>
                    Bonjour Salma, votre abonnement trimestriel arrive à échéance dans 3 jours. Passez à la salle pour le renouveler.
                  </blockquote>
                </figure>
              </article>
            </div>
          </div>
        </section>

        <section className={styles.how} id="fonctionnement" aria-labelledby="how-titre">
          <div className={styles.wrap}>
            <div className={styles["section-head"]}>
              <h2 className={styles.h2} id="how-titre">Prêt en trois étapes.</h2>
              <p className={styles["section-lead"]}>
                Démarrez votre première salle rapidement, avec vos propres formules et les bons droits pour chaque membre de l’équipe.
              </p>
            </div>
            <ol className={styles.steps} role="list">
              <li>
                <span className={styles["step-num"]} aria-hidden="true">01</span>
                <h3>Configurez votre salle</h3>
                <p>Renseignez le nom de la salle, son fuseau horaire et vos formules d’abonnement.</p>
              </li>
              <li>
                <span className={styles["step-num"]} aria-hidden="true">02</span>
                <h3>Ajoutez vos adhérents</h3>
                <p>Créez une fiche par adhérent et rattachez-la à sa formule active.</p>
              </li>
              <li>
                <span className={styles["step-num"]} aria-hidden="true">03</span>
                <h3>Suivez paiements et renouvellements</h3>
                <p>Enregistrez chaque paiement en MAD et traitez les échéances à venir.</p>
              </li>
            </ol>
          </div>
        </section>

        <section className={styles.close} aria-labelledby="close-titre">
          <div className={styles.wrap}>
            <div className={styles.panel}>
              <div>
                <h2 id="close-titre">Vous gérez une salle de sport ?</h2>
                <p>
                  Demandez votre essai gratuit : une personne de notre équipe vérifie chaque demande, puis vous recevez votre accès par e-mail.
                </p>
              </div>
              <div className={styles["panel-cta"]}>
                <Link className={`${styles.btn} ${styles["btn-dark"]}`} href={TRIAL_REQUEST_PATH}>
                  {TRIAL_REQUEST_LABEL}
                  <ArrowRight className="size-4" aria-hidden="true" />
                </Link>
                <Link className={`${styles.btn} ${styles["btn-white"]}`} href="/login">
                  Se connecter
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className={styles.foot}>
        <div className={styles.wrap}>
          <a className={styles.brand} href="#top" aria-label="Gymtrack, haut de page">
            Gymtrack<span className={styles.dot} aria-hidden="true">.</span>
          </a>
          <p>Gestion de salles de sport au Maroc.</p>
          <div className={styles.actions}>
            <Link className={styles.login} href={TRIAL_REQUEST_PATH}>{TRIAL_REQUEST_LABEL}</Link>
            <Link className={styles.login} href="/login" prefetch={false}>Se connecter</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
