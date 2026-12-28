export default function GymLoading() {
  return (
    <div aria-busy="true" aria-label="Chargement de Ma salle" className="flex max-w-2xl flex-col gap-5 px-4 pt-6 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-2">
        <div className="h-7 w-36 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        <div className="h-4 w-72 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
      </div>
      <div className="h-44 w-full animate-pulse rounded-2xl bg-muted motion-reduce:animate-none" />
      <div className="h-80 w-full animate-pulse rounded-2xl bg-muted motion-reduce:animate-none" />
    </div>
  );
}
