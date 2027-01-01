import { OperationalListSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function ReportLoading() {
  return <OperationalListSkeleton label="Chargement du rapport mensuel" filterCount={2} description />;
}
