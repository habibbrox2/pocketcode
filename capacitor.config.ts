import type { CapacitorConfig } from "@capacitor/cli";

// The embedded Kotlin server serves the bundled UI and API on loopback.
// CAPACITOR_SERVER_URL can still override it for live-reload development.
const serverUrl = process.env.CAPACITOR_SERVER_URL ?? "http://127.0.0.1:4317";

const config: CapacitorConfig = {
  appId: "app.pocketharness.claude",
  appName: "Pocket Code",
  webDir: "out",
  server: {
    url: serverUrl,
    cleartext: serverUrl.startsWith("http://"),
    appStartPath: "/workspace/",
  },
  android: {
    allowMixedContent: false,
    backgroundColor: "#0b0c0e",
  },
  plugins: {
    // Keep Capacitor's backButton handling enabled: the app registers a
    // listener (NativeRuntime) and owns back navigation layer-by-layer.
    App: {
      disableBackButtonHandler: false,
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#0b0c0e",
    },
  },
};

export default config;
