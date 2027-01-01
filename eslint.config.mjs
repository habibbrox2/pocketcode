import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  ...nextCoreWebVitals,
  // src/components/affectui/** and src/components/magicui/** are vendored MIT source (see those folders' READMEs): upstream code is kept verbatim, so it is not linted here.
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "android/**", "src/components/affectui/**", "src/components/magicui/**"]),
]);
