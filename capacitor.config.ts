import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.pocketharness.claude",
  appName: "Pocket Harness",
  webDir: "public",
  server: {
    // Android emulator loopback for `next start` on the development host.
    // Set an HTTPS deployment URL before creating a distributable build.
    url: process.env.CAPACITOR_SERVER_URL ?? "http://10.0.2.2:3000/workspace",
    cleartext: process.env.CAPACITOR_SERVER_URL ? false : true,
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
