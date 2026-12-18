import type { Metadata, Viewport } from "next";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/noto-sans-arabic";
import "./globals.css";
import { Routinee } from "@/components/routinee";
import { LanguageProvider } from "@/components/language";

export const metadata: Metadata = {
  title: "Routinee",
  description: "Plan daily tasks, track goals, and share private leaderboards with friends.",
  manifest: "/manifest.webmanifest",
  applicationName: "Routinee",
  appleWebApp: { capable: true, title: "Routinee", statusBarStyle: "default" },
  icons: { icon: "/icons/favicon.ico", apple: "/icons/icon-apple.png" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#4238A7",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <LanguageProvider><Routinee />{children}</LanguageProvider>
      </body>
    </html>
  );
}
