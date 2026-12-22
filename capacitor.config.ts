import type { CapacitorConfig } from "@capacitor/cli";

const serverUrl = process.env.CAPACITOR_SERVER_URL;

const config: CapacitorConfig = {
  appId: "app.pocketharness.claude",
  appName: "Pocket Code",
  webDir: "out",
  // No server URL by default: the production app loads bundled web assets
  // (static export in `out/`) locally, like a real installed Android app.
  // Set CAPACITOR_SERVER_URL only for live-reload development.
  server: serverUrl
    ? {
        url: serverUrl,
        cleartext: serverUrl.startsWith("http://"),
        appStartPath: "/workspace/index.html",
      }
    : {
        // Dotted path required: Capacitor's html5mode local server would
        // otherwise serve the root landing document for "/workspace".
        appStartPath: "/workspace/index.html",
      },
  android: {
    allowMixedContent: false,
    backgroundColor: "#0b0c0e",
  },
  plugins: {
    StatusBar: {
      style: "DARK",
      backgroundColor: "#0b0c0e",
    },
  },
};

export default config;
