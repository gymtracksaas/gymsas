import type { Metadata } from "next";
import Link from "next/link";
import styles from "./page.module.css";
import { ThemeSwitch } from "@/components/theme-switch";

export const metadata: Metadata = {
  title: "Gymtrack, la gestion de votre salle de sport au Maroc",
  description:
    "Gymtrack aide les gérants de salles de sport au Maroc à suivre leurs adhérents, enregistrer les paiements en MAD et préparer les relances.",
};

const members = [
  { name: "Hamza R.", plan: "Mensuel", due: "il y a 5 jours", amount: "300 MAD", status: "En retard", tone: "retard" },
  { name: "Anas T.", plan: "Mensuel", due: "demain", amount: "300 MAD", status: "À renouveler", tone: "renouv" },
  { name: "Salma E.", plan: "Trimestriel", due: "dans 3 jours", amount: "800 MAD", status: "À renouveler", tone: "renouv" },
  { name: "Youssef B.", plan: "Mensuel", due: "dans 24 jours", amount: "300 MAD", status: "Actif", tone: "actif" },
  { name: "Imane K.", plan: "Annuel", due: "dans 4 mois", amount: "2 400 MAD", status: "Actif", tone: "actif" },
];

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
              <Link className={`${styles.btn} ${styles["btn-dark"]}`} href="/book-demo">Demander une démo</Link>
            </div>
          </div>
        </div>
      </header>

      <main id="contenu">
        <div className={styles.hero}>
          <div className={styles.wrap}>
            <h1><span>Votre salle,</span> <span>sous contrôle.</span></h1>
            <p className={styles.lead}>Suivez vos adhérents, enregistrez les paiements en MAD et préparez vos relances, au même endroit.</p>
            <div className={styles.cta}>
              <Link className={`${styles.btn} ${styles["btn-dark"]}`} href="/book-demo">Demander une démo</Link>
              <Link className={`${styles.btn} ${styles["btn-white"]}`} href="/login">Se connecter</Link>
            </div>

            <section id="apercu" className={styles.board} aria-labelledby="apercu-titre">
              <div className={styles["board-head"]}>
                <h2 id="apercu-titre">Suivi des adhérents</h2>
                <span className={styles.fake}>Exemple fictif</span>
              </div>
              <dl className={styles.totals}>
                <div><dt>Adhérents actifs</dt><dd>128</dd></div>
                <div><dt>Enregistré ce mois</dt><dd>24&nbsp;300 <abbr title="dirhams marocains">MAD</abbr></dd></div>
                <div><dt>Échéances cette semaine</dt><dd>14</dd></div>
              </dl>

              <div className={styles.cols} aria-hidden="true">
                <span>Adhérent</span><span>Formule</span><span>Échéance</span><span>Montant</span><span>Statut</span>
              </div>
              <ul role="list">
                {members.map((member) => (
                  <li className={`${styles.row} ${member.tone === "retard" ? styles.late : ""}`} key={member.name}>
                    <div className={styles.name}><strong>{member.name}</strong></div>
                    <span className={styles.plan}><span className={styles.sr}>Formule : </span>{member.plan}</span>
                    <span className={styles.due}><span className={styles.sr}>Échéance : </span>{member.due}</span>
                    <span className={styles.amount}><span className={styles.sr}>Montant : </span>{member.amount}</span>
                    <span className={styles.status}><span className={styles.sr}>Statut : </span><span className={`${styles.badge} ${styles[member.tone]}`}>{member.status}</span></span>
                  </li>
                ))}
              </ul>
              <p className={styles["board-note"]}>Illustration fictive : noms, montants et chiffres inventés. Aucune donnée client ou activité réelle n’est affichée.</p>
            </section>
          </div>
        </div>

        <section className={styles.jobs} id="avantages" aria-labelledby="jobs-titre">
          <div className={styles.wrap}>
            <h2 className={styles.h2} id="jobs-titre">Trois tâches du quotidien, au même endroit.</h2>

            <div className={styles.job}>
              <div className={styles["job-copy"]}>
                <h3>Adhérents</h3>
                <p>Sachez qui est à jour, qui doit renouveler et qui a dépassé son échéance. Chaque adhérent a un statut clair dans la liste.</p>
              </div>
              <ul className={`${styles.specimen} ${styles.legend}`} role="list">
                <li><span className={`${styles.badge} ${styles.actif}`}>Actif</span><span>Abonnement en cours.</span></li>
                <li><span className={`${styles.badge} ${styles.renouv}`}>À renouveler</span><span>Échéance proche.</span></li>
                <li><span className={`${styles.badge} ${styles.retard}`}>En retard</span><span>Échéance dépassée.</span></li>
              </ul>
            </div>

            <div className={styles.job}>
              <div className={styles["job-copy"]}>
                <h3>Paiements</h3>
                <p>Enregistrez manuellement chaque paiement en MAD dès que vous le recevez, puis retrouvez le total enregistré.</p>
              </div>
              <div className={`${styles.specimen} ${styles.slip}`} role="group" aria-label="Exemple fictif de paiement enregistré manuellement">
                <p className={styles["slip-title"]}>Exemple fictif de paiement</p>
                <dl>
                  <div><dt>Adhérent</dt><dd>Salma E.</dd></div>
                  <div><dt>Formule</dt><dd>Trimestriel</dd></div>
                  <div><dt>Date</dt><dd>12 juin 2025</dd></div>
                  <div className={styles.sum}><dt>Montant</dt><dd>800 MAD</dd></div>
                </dl>
              </div>
            </div>

            <div className={styles.job}>
              <div className={styles["job-copy"]}>
                <h3>Relances</h3>
                <p>Repérez les abonnements qui arrivent à échéance ou qui sont dépassés, puis relancez vos adhérents au bon moment.</p>
              </div>
              <figure className={styles.msg}>
                <figcaption>Message de relance, exemple fictif</figcaption>
                <blockquote>Bonjour Salma, votre abonnement trimestriel arrive à échéance dans 3 jours. Passez à la salle pour le renouveler.</blockquote>
              </figure>
            </div>
          </div>
        </section>

        <section className={styles.how} id="fonctionnement" aria-labelledby="how-titre">
          <div className={styles.wrap}>
            <h2 className={styles.h2} id="how-titre">Prêt en trois étapes.</h2>
            <ol className={styles.steps} role="list">
              <li><h3>Configurez votre salle</h3><p>Renseignez le nom de la salle et vos formules d’abonnement.</p></li>
              <li><h3>Ajoutez vos adhérents</h3><p>Créez une fiche par adhérent et rattachez-la à sa formule.</p></li>
              <li><h3>Suivez paiements et renouvellements</h3><p>Enregistrez chaque paiement et repérez les échéances à venir.</p></li>
            </ol>
          </div>
        </section>

        <section className={styles.close} aria-labelledby="close-titre">
          <div className={styles.wrap}><div className={styles.panel}>
            <h2 id="close-titre">Vous gérez une salle de sport ?</h2>
            <p>Demandez une démo : notre équipe examinera votre demande et vous recontactera. Aucun rendez-vous n’est confirmé automatiquement.</p>
            <div className={styles.cta}>
              <Link className={`${styles.btn} ${styles["btn-white"]}`} href="/book-demo">Demander une démo</Link>
              <Link className={`${styles.btn} ${styles["btn-white"]}`} href="/login">Se connecter</Link>
            </div>
          </div></div>
        </section>
      </main>

      <footer className={styles.foot}>
        <div className={styles.wrap}>
          <a className={styles.brand} href="#top" aria-label="Gymtrack, haut de page">Gymtrack<span className={styles.dot} aria-hidden="true">.</span></a>
          <p>Gestion de salles de sport au Maroc.</p>
          <div className={styles.actions}>
            <Link className={styles.login} href="/book-demo">Demander une démo</Link>
            <Link className={styles.login} href="/login">Se connecter</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
