import { ListPageSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function RolesLoading() {
  return <ListPageSkeleton label="Chargement des rôles" rows={4} />;
}
