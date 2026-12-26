import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

import { SessionRevisionAnnouncer } from "@/lib/auth/session-revision-announcer";

const geist = localFont({ src: "./fonts/geist-latin.woff2", variable: "--font-geist", weight: "100 900", display: "swap" });

export const metadata: Metadata = {
  title: "Gymtrack",
  description: "Gymtrack — gestion de salle de sport",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html className={`dark ${geist.variable}`} lang="fr" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: 'try{document.documentElement.classList.toggle("dark",localStorage.getItem("gymtrack-theme")!=="light")}catch{}' }} />
      </head>
      <body>{children}<SessionRevisionAnnouncer /></body>
    </html>
  );
}
