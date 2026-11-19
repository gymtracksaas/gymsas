import { ListPageSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function PlansLoading() {
  return <ListPageSkeleton label="Loading plans" filters rows={4} />;
}
