import { OperationalListSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function HistoryLoading() {
  return <OperationalListSkeleton label="Chargement de l’historique" filterCount={6} description />;
}
