import type { Metadata } from "next";
import { Geist, Geist_Mono, IBM_Plex_Sans_Arabic } from "next/font/google";
import { cookies, headers } from "next/headers";
import "./globals.css";
import { LanguageProvider } from "@/lib/context/LanguageContext";
import { ThemeProvider } from "@/lib/context/ThemeContext";
import { SidebarProvider } from "@/lib/context/SidebarContext";
import { SettingsProvider } from "@/lib/context/SettingsContext";
import {
  LANGUAGE_COOKIE,
  languageDirection,
  resolveLanguage,
} from "@/lib/i18n/language";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const ibmPlexSansArabic = IBM_Plex_Sans_Arabic({
  variable: "--font-ibm-plex-sans-arabic",
  subsets: ["arabic", "latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "HumAi - Smart HR & Operations Platform",
  description: "HumAi - Smart Multi-Tenant HR & Operations Management Platform",
  manifest: "/manifest.json",
  icons: {
    icon: "/icon.svg",
    shortcut: "/icon.svg",
    apple: "/icon.svg",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const cookieStore = await cookies();
  const headerStore = await headers();
  const language = resolveLanguage(
    cookieStore.get(LANGUAGE_COOKIE)?.value,
    headerStore.get("accept-language")
  );

  return (
    <html
      lang={language}
      dir={languageDirection(language)}
      className={`${geistSans.variable} ${geistMono.variable} ${ibmPlexSansArabic.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col bg-(--bg) text-(--text-primary) antialiased">
        <ThemeProvider>
          <LanguageProvider initialLanguage={language}>
            <SettingsProvider>
              <SidebarProvider>
                {children}
              </SidebarProvider>
            </SettingsProvider>
          </LanguageProvider>
        </ThemeProvider>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if ('serviceWorker' in navigator) {
                window.addEventListener('load', function() {
                  navigator.serviceWorker.register('/sw.js').then(function(reg) {
                    console.log('SW registered:', reg.scope);
                  }).catch(function(err) {
                    console.warn('SW registration failed:', err);
                  });
                });
              }
            `,
          }}
        />
      </body>
    </html>
  );
}
