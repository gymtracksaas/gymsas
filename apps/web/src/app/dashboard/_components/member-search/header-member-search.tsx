"use client";

import dynamic from "next/dynamic";
import { Search } from "lucide-react";
import { useEffect, useId, useRef, useState, type ComponentProps, type FocusEvent, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTrigger, focusFirstField } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { MEMBER_SEARCH_MAX_QUERY } from "../../_lib/member-search-result";
import type { MemberSearchWorkspace } from "./member-search-results";
import { moveInResults } from "./move-in-results";

const MemberSearchResults = dynamic(() => import("./member-search-results"), {
  ssr: false,
  loading: () => <p className="px-3 py-2 text-sm text-muted-foreground" role="status">Recherche…</p>,
});

const TITLE = "Rechercher un membre";
const OPEN_POPUP = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

function leaves(area: HTMLElement | null, target: EventTarget | null) {
  return target instanceof Node && !area?.contains(target) && !document.querySelector(OPEN_POPUP);
}

function SearchField({ className, ...props }: ComponentProps<typeof Input>) {
  return (
    <div className="relative">
      <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        {...props}
        aria-label={TITLE}
        autoComplete="off"
        className={cn("rounded-full pl-10", className)}
        enterKeyHint="search"
        maxLength={MEMBER_SEARCH_MAX_QUERY}
        placeholder="Nom, téléphone ou code"
        type="search"
      />
    </div>
  );
}

export function HeaderMemberSearch({ workspace }: { workspace: MemberSearchWorkspace }) {
  const area = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const resultsId = useId();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const query = text.trim();
  const showsResults = open && query !== "";

  useEffect(() => {
    if (!showsResults) return;
    const onPointerDown = (event: PointerEvent) => {
      if (leaves(area.current, event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [showsResults]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && showsResults && event.currentTarget.contains(event.target as Node)) {
      event.preventDefault();
      event.stopPropagation();
      field.current?.focus();
      setOpen(false);
      return;
    }
    if (event.key === "ArrowDown" && query) setOpen(true);
    moveInResults(event);
  }

  function onBlur(event: FocusEvent<HTMLDivElement>) {
    if (leaves(event.currentTarget, event.relatedTarget)) setOpen(false);
  }

  return (
    <div className="relative hidden w-full max-w-md lg:block" onBlur={onBlur} onKeyDown={onKeyDown} ref={area} role="search">
      <SearchField
        aria-controls={showsResults ? resultsId : undefined}
        className="h-10 border-transparent bg-background hover:border-input dark:bg-background"
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        ref={field}
        value={text}
      />
      {showsResults ? (
        <div className="absolute top-full left-0 z-10 mt-2 max-h-[min(36rem,calc(100dvh-6rem))] w-[32rem] overflow-y-auto overscroll-contain rounded-2xl border border-border bg-popover p-1 text-popover-foreground shadow-xl">
          <MemberSearchResults
            id={resultsId}
            onFocusLost={() => field.current?.focus()}
            onLeave={() => setOpen(false)}
            query={query}
            workspace={workspace}
          />
        </div>
      ) : null}
    </div>
  );
}

export function PhoneMemberSearch({ workspace }: { workspace: MemberSearchWorkspace }) {
  const resultsId = useId();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const query = text.trim();

  return (
    <Dialog
      onOpenChange={(next) => {
        setText("");
        setOpen(next);
      }}
      open={open}
    >
      <DialogTrigger asChild>
        <Button aria-label={TITLE} className="text-muted-foreground lg:hidden" size="icon-operational" type="button" variant="ghost">
          <Search aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="max-sm:top-0 max-sm:max-h-dvh max-sm:rounded-none"
        lang="fr-MA"
        onKeyDown={moveInResults}
        onOpenAutoFocus={focusFirstField}
      >
        <DialogHeader title={TITLE} />
        <SearchField
          aria-controls={query ? resultsId : undefined}
          className="h-11"
          onChange={(event) => setText(event.target.value)}
          value={text}
        />
        {query ? (
          <div className="-mx-3 mt-2">
            <MemberSearchResults
              id={resultsId}
              onFocusLost={() => undefined}
              onLeave={() => setOpen(false)}
              query={query}
              workspace={workspace}
            />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
