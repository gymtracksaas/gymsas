export default function MemberImportLoading() {
  return (
    <div aria-busy="true" className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
      <div className="h-9 w-56 animate-pulse rounded-lg bg-muted" />
      <div className="h-40 w-full animate-pulse rounded-2xl bg-muted" />
      <div className="h-56 w-full animate-pulse rounded-2xl bg-muted" />
    </div>
  );
}
