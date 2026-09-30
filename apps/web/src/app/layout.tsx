import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Gymtrack",
  description: "Gymtrack — gym management",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
