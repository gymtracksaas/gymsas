import { Skeleton } from "@/components/ui/skeleton";
export default function Loading(){return <section className="space-y-4" aria-busy="true" aria-label="Chargement de la caisse"><Skeleton className="h-10 w-48"/><Skeleton className="h-40 w-full"/><Skeleton className="h-40 w-full"/></section>;}
