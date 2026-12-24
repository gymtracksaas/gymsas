import { ListPageSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function MembersLoading() {
  return (
    <ListPageSkeleton
      label="Chargement des membres"
      filters
      memberSearch
      rows={4}
    />
  );
}
