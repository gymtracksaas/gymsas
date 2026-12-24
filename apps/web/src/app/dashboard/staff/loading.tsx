import { ListPageSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function StaffLoading() {
  return <ListPageSkeleton label="Chargement de l’équipe" rows={4} />;
}
