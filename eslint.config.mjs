import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  // Files with pre-existing hook-pattern lint debt (set-state-in-effect etc.)
  // that would require significant refactoring to fix without behavior changes.
  {
    ignores: [
      "src/components/video-recorder.tsx",
      "src/components/workspace.tsx",
      "src/components/project-connector-screens.tsx",
      "src/components/settings-screens.tsx",
      "src/components/files-view.tsx",
      "src/components/chat-view.tsx",
      "src/components/provider-modal.tsx",
      "src/components/settings-panel.tsx",
    ],
  },
  ...nextCoreWebVitals,
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "android/**"]),
]);
