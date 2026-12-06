import { OperationalListSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function PaymentsLoading() {
  return <OperationalListSkeleton label="Chargement des encaissements" filterCount={4} description />;
}
