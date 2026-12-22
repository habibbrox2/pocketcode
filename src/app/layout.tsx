import type { Metadata, Viewport } from "next";
import { NativeRuntime } from "@/components/native-runtime";
import "./globals.css";
import "./native-screens.css";

export const metadata: Metadata = {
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
        <NativeRuntime />
        {children}
      </body>
    </html>
  );
}
