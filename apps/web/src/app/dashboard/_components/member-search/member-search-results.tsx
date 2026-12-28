import { useEffect, useEffectEvent, useState } from "react";

import { PRIMARY_ACTION_CLASS } from "@/components/actions";
import { Button } from "@/components/ui/button";
import { WorkspaceLink } from "@/components/unsaved-changes";
import { newMemberHref } from "../../_lib/member-prefill";
import type { CheckoutCapabilities } from "../../deadlines/checkout-capabilities";
import { CheckoutWorkspace, useCheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { MessageScopeProvider, type MessageScope } from "../member-message/message-scope";
import { MemberSearchRow } from "./member-search-row";
import { useMemberSearch } from "./use-member-search";

export interface MemberSearchWorkspace {
  checkout: CheckoutCapabilities;
  messages: MessageScope;
}

type ResultsProps = { id: string; onFocusLost: () => void; onLeave: () => void; query: string };

function foundText(count: number, hasMore: boolean, archived: boolean): string {
  if (hasMore) return `Les ${count} premiers membres sont affichés. Précisez votre recherche.`;
  const place = archived ? " dans les archives" : "";
  return count === 1 ? `1 membre trouvé${place}` : `${count} membres trouvés${place}`;
}

function Results({ id, onFocusLost, onLeave, organizationId, query }: ResultsProps & { organizationId: string }) {
  const paymentsVersion = useCheckoutWorkspace()?.paymentsVersion ?? 0;
  const [archivesFor, setArchivesFor] = useState<string | null>(null);
  const archived = archivesFor === query;
  const { answer, loading, refresh } = useMemberSearch(organizationId, query, archived, paymentsVersion);
  const found = answer?.ok ? answer : null;
  const failure = !loading && answer && !answer.ok ? answer.message : null;
  const keepFocus = useEffectEvent(() => {
    if (document.activeElement === document.body) onFocusLost();
  });

  useEffect(() => {
    if (answer) keepFocus();
  }, [answer]);

  return (
    <div aria-busy={loading} id={id}>
      <p className="px-3 py-2 text-sm text-muted-foreground empty:hidden" role="status">
        {found ? (found.items.length ? foundText(found.items.length, found.hasMore, archived) : archived ? "Aucun membre archivé trouvé" : "Aucun membre trouvé") : loading ? "Recherche…" : ""}
      </p>
      {failure ? (
        <div className="flex flex-wrap items-center gap-3 px-3 py-2">
          <p className="text-sm text-danger-foreground" role="alert">{failure}</p>
          <Button onClick={refresh} size="operational" type="button" variant="outline">Réessayer</Button>
        </div>
      ) : null}
      {found?.items.length ? (
        <ul aria-label={archived ? "Membres archivés trouvés" : "Membres trouvés"} className="divide-y divide-border">
          {found.items.map((item) => (
            <MemberSearchRow item={item} key={item.member.id} onLeave={onLeave} onPhoneSaved={refresh} organizationId={organizationId} />
          ))}
        </ul>
      ) : null}
      {found?.items.length === 0 && found.newMemberForm ? (
        <div className="px-3 pt-1 pb-3" data-search-choice>
          <WorkspaceLink
            className={`${PRIMARY_ACTION_CLASS} max-sm:w-auto`}
            href={newMemberHref(found.newMemberForm, organizationId, query)}
            onNavigate={onLeave}
            scroll={found.newMemberForm === "new"}
          >
            Nouveau membre
          </WorkspaceLink>
        </div>
      ) : null}
      <div className="border-t border-border px-3 py-2" data-search-choice>
        <Button onClick={() => setArchivesFor(archived ? null : query)} size="operational" type="button" variant="ghost">
          {archived ? "Revenir à la liste des membres" : "Chercher dans les archives"}
        </Button>
      </div>
    </div>
  );
}

export default function MemberSearchResults({ workspace, ...props }: ResultsProps & { workspace: MemberSearchWorkspace }) {
  return (
    <CheckoutWorkspace capabilities={workspace.checkout}>
      <MessageScopeProvider scope={workspace.messages}>
        <Results {...props} organizationId={workspace.messages.organizationId} />
      </MessageScopeProvider>
    </CheckoutWorkspace>
  );
}
