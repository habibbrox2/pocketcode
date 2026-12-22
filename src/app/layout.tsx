import type { Metadata, Viewport } from "next";
import { NativeRuntime } from "@/components/native-runtime";
import "./globals.css";
import "./native-screens.css";

export const metadata: Metadata = {
  title: { default: "Pocket Harness — Claude Code on Android", template: "%s · Pocket Harness" },
  description: "An unofficial Android-first Claude Code harness with custom Anthropic and OpenAI-compatible providers, human-approved tools, and persistent coding sessions.",
  applicationName: "Pocket Harness",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Pocket Harness", statusBarStyle: "black-translucent" },
  icons: { icon: "/icon.svg" },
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
