import type { ComponentProps, MouseEvent } from "react";
import { useRouter } from "next/navigation";

type LinkProps = ComponentProps<"a"> & {
  href: string;
  prefetch?: boolean;
  onNavigate?: (event: { preventDefault: () => void }) => void;
};

export function useLinkStatus() {
  return { pending: false };
}

export default function AppLink({ href, onClick, onNavigate, prefetch, ...props }: LinkProps) {
  const router = useRouter();
  void prefetch;
  function navigate(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    let prevented = false;
    onNavigate?.({ preventDefault: () => { prevented = true; } });
    if (!prevented) router.push(href);
  }
  return <a {...props} href={href} onClick={navigate} />;
}
