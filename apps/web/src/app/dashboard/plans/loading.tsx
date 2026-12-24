import { ListPageSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function PlansLoading() {
  return <ListPageSkeleton label="Chargement des formules" filters rows={4} />;
}
