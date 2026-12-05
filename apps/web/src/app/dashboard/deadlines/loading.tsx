import { OperationalListSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function DeadlinesLoading() {
  return <OperationalListSkeleton label="Chargement des échéances" filterCount={2} action />;
}
