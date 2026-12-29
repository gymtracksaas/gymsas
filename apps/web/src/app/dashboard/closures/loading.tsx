import { OperationalListSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function ClosuresLoading() {
  return <OperationalListSkeleton label="Chargement des fermetures" filterCount={4} description />;
}
