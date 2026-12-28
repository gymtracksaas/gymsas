import { OperationalListSkeleton } from "@/app/dashboard/_components/loading-skeletons";

export default function SubscriptionLoading() {
  return <OperationalListSkeleton label="Chargement de votre abonnement" filterCount={0} description />;
}
