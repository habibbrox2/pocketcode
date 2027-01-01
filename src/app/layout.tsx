import type { Metadata, Viewport } from "next";
import { NativeRuntime } from "@/components/native-runtime";
import { AppSplash } from "@/components/app-splash";
import "./globals.css";
import "./native-screens.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: { default: "Pocket Code", template: "%s · Pocket Code" },
  description: "Pocket Code — your provider, your pocket. Mobile coding workspace with custom Anthropic and OpenAI-compatible providers, human-approved tools, and persistent coding sessions.",
  applicationName: "Pocket Code",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Pocket Code", statusBarStyle: "black-translucent" },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: "/icons/icon-192.png",
  },
  openGraph: {
    title: "Pocket Code",
    description: "Your provider. In your pocket. Android-first coding workspace with human-approved tools.",
    siteName: "Pocket Code",
    type: "website",
    images: [{ url: "/banners/og-1200x630.png", width: 1200, height: 630, alt: "Pocket Code — your provider, in your pocket" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Pocket Code",
    description: "Your provider. In your pocket.",
    images: ["/banners/og-1200x630.png"],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: "#0b0c0e",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <AppSplash />
        <NativeRuntime />
        {children}
      </body>
    </html>
  );
}
