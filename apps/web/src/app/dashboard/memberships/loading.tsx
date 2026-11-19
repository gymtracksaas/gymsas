import { ListPageSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function MembershipsLoading() {
  return (
    <ListPageSkeleton
      label="Loading memberships"
      filters
      memberSearch
      rows={4}
    />
  );
}
