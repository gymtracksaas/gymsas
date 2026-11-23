import { ListPageSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function MembersLoading() {
  return (
    <ListPageSkeleton
      label="Loading members"
      filters
      memberSearch
      rows={4}
    />
  );
}
