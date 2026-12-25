import { ListPageSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function MembershipsLoading() {
  return (
    <ListPageSkeleton
      label="Chargement des abonnements"
      filters
      memberSearch
      rows={4}
    />
  );
}
