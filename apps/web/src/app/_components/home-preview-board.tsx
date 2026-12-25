"use client";

import { Button } from "@/components/ui/button";
import { groupThousands } from "@/lib/format";
import { useState } from "react";
import { Check, RotateCcw } from "lucide-react";
import styles from "../page.module.css";

type MemberTone = "retard" | "renouv" | "actif";
type FilterKey = "all" | MemberTone;

interface DemoMember {
  id: string;
  siteId: "atlas" | "ocean";
  name: string;
  code: string;
  plan: string;
  due: string;
  amountMad: number;
  status: string;
  tone: MemberTone;
}

const SITES = [
  { id: "atlas" as const, label: "Salle Atlas · Casablanca", activeBase: 128, collectedBase: 24300 },
  { id: "ocean" as const, label: "Salle Océan · Rabat", activeBase: 94, collectedBase: 18600 },
];

const INITIAL_MEMBERS: readonly DemoMember[] = [
  { id: "m1", siteId: "atlas", name: "Hamza R.", code: "GT-001042", plan: "Mensuel", due: "il y a 5 jours", amountMad: 300, status: "En retard", tone: "retard" },
  { id: "m2", siteId: "atlas", name: "Anas T.", code: "GT-001089", plan: "Mensuel", due: "demain", amountMad: 300, status: "À renouveler", tone: "renouv" },
  { id: "m3", siteId: "atlas", name: "Salma E.", code: "GT-001104", plan: "Trimestriel", due: "dans 3 jours", amountMad: 800, status: "À renouveler", tone: "renouv" },
  { id: "m4", siteId: "atlas", name: "Youssef B.", code: "GT-001118", plan: "Mensuel", due: "dans 24 jours", amountMad: 300, status: "Actif", tone: "actif" },
  { id: "m5", siteId: "atlas", name: "Imane K.", code: "GT-001135", plan: "Annuel", due: "dans 4 mois", amountMad: 2400, status: "Actif", tone: "actif" },
  { id: "m6", siteId: "ocean", name: "Mehdi A.", code: "GT-002014", plan: "Mensuel", due: "il y a 2 jours", amountMad: 350, status: "En retard", tone: "retard" },
  { id: "m7", siteId: "ocean", name: "Kenza M.", code: "GT-002029", plan: "Trimestriel", due: "dans 4 jours", amountMad: 900, status: "À renouveler", tone: "renouv" },
  { id: "m8", siteId: "ocean", name: "Othmane L.", code: "GT-002041", plan: "Mensuel", due: "dans 19 jours", amountMad: 350, status: "Actif", tone: "actif" },
  { id: "m9", siteId: "ocean", name: "Nadia S.", code: "GT-002058", plan: "Semestriel", due: "dans 3 mois", amountMad: 1600, status: "Actif", tone: "actif" },
];

function formatMad(value: number): string {
  return groupThousands(value.toString());
}

export function HomePreviewBoard() {
  const [siteId, setSiteId] = useState<"atlas" | "ocean">("atlas");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [paidIds, setPaidIds] = useState<readonly string[]>([]);

  const site = SITES.find((entry) => entry.id === siteId) ?? SITES[0];
  const siteMembers = INITIAL_MEMBERS.filter((m) => m.siteId === siteId).map((m) =>
    paidIds.includes(m.id)
      ? { ...m, due: "aujourd’hui · payé", status: "Actif", tone: "actif" as const }
      : m,
  );

  const visibleMembers =
    filter === "all" ? siteMembers : siteMembers.filter((m) => m.tone === filter);

  const collectedDelta = INITIAL_MEMBERS.filter(
    (m) => m.siteId === siteId && paidIds.includes(m.id),
  ).reduce((sum, m) => sum + m.amountMad, 0);

  const dueCount = siteMembers.filter((m) => m.tone !== "actif").length;
  const lateCount = siteMembers.filter((m) => m.tone === "retard").length;
  const renewCount = siteMembers.filter((m) => m.tone === "renouv").length;
  const activeCount = siteMembers.filter((m) => m.tone === "actif").length;
  const hasSimulatedPayments = paidIds.length > 0;

  function markPaid(id: string) {
    setPaidIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }

  return (
    <section id="apercu" className={styles.board} aria-labelledby="apercu-titre">
      <div className={styles["board-chrome"]}>
        <div className={styles["board-chrome-left"]}>
          <span className={styles["board-dot"]} aria-hidden="true" />
          <h2 id="apercu-titre">Suivi des adhérents</h2>
        </div>

        <div className={styles["site-tabs"]} role="group" aria-label="Changer de site fictif">
          {SITES.map((entry) => (
            <Button variant="unstyled"
              key={entry.id}
              type="button"
              aria-pressed={siteId === entry.id}
              className={`${styles["site-tab"]} ${siteId === entry.id ? styles["site-tab-active"] : ""}`}
              onClick={() => {
                setSiteId(entry.id);
                setFilter("all");
              }}
            >
              {entry.label}
            </Button>
          ))}
        </div>

        <div className={styles["board-chrome-right"]}>
          {hasSimulatedPayments ? (
            <Button variant="unstyled"
              type="button"
              className={styles["reset-btn"]}
              onClick={() => setPaidIds([])}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              Réinitialiser
            </Button>
          ) : null}
          <span className={styles.fake}>Démo interactive · fictif</span>
        </div>
      </div>

      <dl className={styles.totals}>
        <div>
          <dt>Adhérents actifs</dt>
          <dd>{site.activeBase + paidIds.filter((id) => INITIAL_MEMBERS.some((m) => m.id === id && m.siteId === siteId)).length}</dd>
        </div>
        <div className={styles["total-money"]}>
          <dt>Enregistré ce mois</dt>
          <dd>
            {formatMad(site.collectedBase + collectedDelta)}{" "}
            <abbr title="dirhams marocains">MAD</abbr>
          </dd>
        </div>
        <div className={dueCount > 0 ? styles["total-alert"] : ""}>
          <dt>Échéances à traiter</dt>
          <dd>{dueCount}</dd>
        </div>
      </dl>

      <div className={styles["board-toolbar"]}>
        <div className={styles["filter-pills"]} role="group" aria-label="Filtrer par statut">
          <Button variant="unstyled"
            type="button"
            aria-pressed={filter === "all"}
            className={`${styles["filter-pill"]} ${filter === "all" ? styles["filter-pill-active"] : ""}`}
            onClick={() => setFilter("all")}
          >
            Tous <span>{siteMembers.length}</span>
          </Button>
          <Button variant="unstyled"
            type="button"
            aria-pressed={filter === "retard"}
            className={`${styles["filter-pill"]} ${filter === "retard" ? styles["filter-pill-active"] : ""}`}
            onClick={() => setFilter("retard")}
          >
            En retard <span>{lateCount}</span>
          </Button>
          <Button variant="unstyled"
            type="button"
            aria-pressed={filter === "renouv"}
            className={`${styles["filter-pill"]} ${filter === "renouv" ? styles["filter-pill-active"] : ""}`}
            onClick={() => setFilter("renouv")}
          >
            À renouveler <span>{renewCount}</span>
          </Button>
          <Button variant="unstyled"
            type="button"
            aria-pressed={filter === "actif"}
            className={`${styles["filter-pill"]} ${filter === "actif" ? styles["filter-pill-active"] : ""}`}
            onClick={() => setFilter("actif")}
          >
            Actifs <span>{activeCount}</span>
          </Button>
        </div>
        <p className={styles["toolbar-hint"]}>
          Cliquez sur <strong>Encaisser</strong> pour tester un règlement en MAD.
        </p>
      </div>

      <div className={styles.cols} aria-hidden="true">
        <span>Adhérent</span>
        <span>Formule</span>
        <span>Échéance</span>
        <span>Montant</span>
        <span>Statut</span>
        <span>Action</span>
      </div>

      <ul role="list">
        {visibleMembers.length === 0 ? (
          <li className={styles["empty-row"]}>
            Aucun adhérent dans cette catégorie sur ce site fictif.
          </li>
        ) : (
          visibleMembers.map((member) => {
            const isPaid = paidIds.includes(member.id);
            const canCollect = member.tone !== "actif";
            return (
              <li
                className={`${styles.row} ${member.tone === "retard" ? styles.late : ""} ${isPaid ? styles["row-paid"] : ""}`}
                key={member.id}
              >
                <div className={styles.name}>
                  <strong>{member.name}</strong>
                  <span className={styles["member-code"]}>{member.code}</span>
                </div>
                <span className={styles.plan}>
                  <span className={styles.sr}>Formule : </span>
                  {member.plan}
                </span>
                <span className={styles.due}>
                  <span className={styles.sr}>Échéance : </span>
                  {member.due}
                </span>
                <span className={styles.amount}>
                  <span className={styles.sr}>Montant : </span>
                  {formatMad(member.amountMad)} MAD
                </span>
                <span className={styles.status}>
                  <span className={styles.sr}>Statut : </span>
                  <span className={`${styles.badge} ${styles[member.tone]}`}>
                    {member.status}
                  </span>
                </span>
                <span className={styles["row-action"]}>
                  {canCollect ? (
                    <Button variant="unstyled"
                      type="button"
                      className={styles["collect-btn"]}
                      onClick={() => markPaid(member.id)}
                    >
                      Encaisser
                    </Button>
                  ) : (
                    <span className={styles["collected-tag"]}>
                      <Check className="size-3.5" aria-hidden="true" />
                      À jour
                    </span>
                  )}
                </span>
              </li>
            );
          })
        )}
      </ul>

      <p className={styles["board-note"]}>
        Illustration fictive interactive : noms, montants et encaissements simulés localement. Aucune donnée client ou activité réelle n’est affichée.
      </p>
    </section>
  );
}
