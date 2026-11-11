import { ListPageSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function RolesLoading() {
  return <ListPageSkeleton label="Loading roles" rows={4} />;
}
