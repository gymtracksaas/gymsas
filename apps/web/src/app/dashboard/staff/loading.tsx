import { ListPageSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function StaffLoading() {
  return <ListPageSkeleton label="Loading staff" rows={4} />;
}
