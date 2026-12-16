import type { Metadata } from "next";
import "./globals.css";

import { SessionRevisionAnnouncer } from "@/lib/auth/session-revision-announcer";

export const metadata: Metadata = {
  title: "Gymtrack",
  description: "Gymtrack — gym management",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html className="dark" lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: 'try{document.documentElement.classList.toggle("dark",localStorage.getItem("gymtrack-theme")!=="light")}catch{}' }} />
      </head>
      <body>{children}<SessionRevisionAnnouncer /></body>
    </html>
  );
}
