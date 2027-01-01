// Pre-workflow structural checks for PocketCode.
//
// Fast, deterministic sanity checks that catch the classes of breakage this
// repo has actually suffered: files referenced at stale paths, API routes
// reading unbounded request bodies, and lint blind spots. This complements
// (does not replace) the real gates: `npm run typecheck`, `npm run lint`,
// and `npm test`. Exits non-zero when a check fails.

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
let failures = 0;

function check(label, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
}

// 1. Files that other tooling/docs reference must exist at the paths claimed.
const requiredFiles = [
  "src/components/workspace.tsx",
  "src/components/chat-view.tsx",
  "src/components/provider-modal.tsx",
  "src/components/video-recorder.tsx",
  "src/components/project-connector-screens.tsx",
  "src/lib/agent.ts",
  "src/lib/provider.ts",
  "src/lib/url-security.ts",
  "src/lib/run-cancellation.ts",
  "src/proxy.ts",
  "src/app/api/agent/stop/route.ts",
  "src/app/api/connectors/oauth/route.ts",
  "eslint.config.mjs",
  ".env.example",
  "android/app/build.gradle",
  "android/gradlew",
];
for (const file of requiredFiles) {
  check(`exists: ${file}`, fs.existsSync(path.join(ROOT, file)));
}

// 2. No API route may read an unbounded JSON body via request.json().
function collectRoutes(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectRoutes(full));
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}
const apiDir = path.join(ROOT, "src/app/api");
const unbounded = collectRoutes(apiDir).filter((file) =>
  fs.readFileSync(file, "utf8").includes("request.json()"),
);
check(
  "all API routes use bounded readJsonBody",
  unbounded.length === 0,
  unbounded.map((f) => path.relative(ROOT, f)).join(", "),
);

// 3. ESLint must not ignore application components (that hid hook debt).
const eslintConfig = fs.readFileSync(path.join(ROOT, "eslint.config.mjs"), "utf8");
check(
  "eslint config has no component ignores",
  !/ignores:\s*\[[^\]]*src\/components/.test(eslintConfig),
);

// 4. Suggestion defaults must reference files that exist.
const suggestions = fs.readFileSync(path.join(ROOT, "src/lib/chat-suggestions.ts"), "utf8");
const referenced = [...suggestions.matchAll(/\bsrc\/[\w./-]+\.tsx?\b/g)].map((m) => m[0]);
const missing = [...new Set(referenced)].filter((f) => !fs.existsSync(path.join(ROOT, f)));
check("chat suggestion paths exist", missing.length === 0, missing.join(", "));

if (failures > 0) {
  console.error(`\npre-workflow check FAILED with ${failures} problem(s)`);
  process.exit(1);
}
console.log("\npre-workflow check passed");
