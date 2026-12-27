import type { ComponentProps } from "react";
import { MemberProfileScreen } from "./screen";

export const dynamic = "force-dynamic";

export default function MemberDetailPage({ params, searchParams }: Omit<ComponentProps<typeof MemberProfileScreen>, "inDialog">) {
  return <MemberProfileScreen params={params} searchParams={searchParams} />;
}
