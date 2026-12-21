import { useEffect, useState, type ReactNode } from "react";

import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { MobileHeader } from "./mobile-header";
import { SidebarPanel, type SidebarPanelProps } from "./sidebar-panel";

export function MobileNavSheet({ bell, ...panel }: SidebarPanelProps & { bell?: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;
    const desktop = window.matchMedia("(min-width: 64rem)");
    const closeOnDesktop = () => { if (desktop.matches) setMobileOpen(false); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [mobileOpen]);

  const closeDialog = () => setMobileOpen(false);

  return (
    <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
      <MobileHeader bell={bell} />
      <SheetContent aria-describedby={undefined} className="p-4" onBackdropClick={closeDialog}>
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <SidebarPanel {...panel} collapsed={false} onClose={closeDialog} onNavigate={closeDialog} />
      </SheetContent>
    </Sheet>
  );
}
