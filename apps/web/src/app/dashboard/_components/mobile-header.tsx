import { Menu } from "lucide-react";

import { ThemeSwitch } from "@/components/theme-switch";
import { Button } from "@/components/ui/button";
import { SheetTrigger } from "@/components/ui/sheet";
import { DashboardBrand } from "./dashboard-brand";

export function MobileHeader({ bell }: { bell?: React.ReactNode }) {
  return (
    <header className="sticky top-0 z-30 flex min-h-14 items-center justify-between gap-3 border-b border-border bg-background px-4 lg:hidden">
      <DashboardBrand />
      <div className="ml-auto flex items-center gap-1">
        {bell}
        <ThemeSwitch />
        <SheetTrigger asChild>
          <Button
            aria-label="Open navigation"
            className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            size="icon-operational"
            type="button"
            variant="outline"
          >
            <Menu aria-hidden="true" />
          </Button>
        </SheetTrigger>
      </div>
    </header>
  );
}
