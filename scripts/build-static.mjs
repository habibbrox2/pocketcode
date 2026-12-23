import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = process.cwd();
const apiDir = path.join(root, "src", "app", "api");
const proxyFile = path.join(root, "src", "proxy.ts");
const tempDir = await mkdtemp(path.join(root, ".static-build-"));
const apiBackup = path.join(tempDir, "api");
const proxyBackup = path.join(tempDir, "proxy.ts");
let movedApi = false;
let movedProxy = false;

try {
  if (existsSync(apiDir)) {
    await rename(apiDir, apiBackup);
    movedApi = true;
  }
  if (existsSync(proxyFile)) {
    await rename(proxyFile, proxyBackup);
    movedProxy = true;
  }

  const require = createRequire(import.meta.url);
  const nextBin = require.resolve("next/dist/bin/next");
  const result = spawnSync(process.execPath, [nextBin, "build"], {
    cwd: root,
    env: { ...process.env, NEXT_STATIC_EXPORT: "1" },
    stdio: "inherit",
  });
  if (result.error) throw result.error;

  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
  } else {
    for (const file of ["index.html", path.join("workspace", "index.html"), "manifest.webmanifest"]) {
      if (!existsSync(path.join(root, "out", file))) {
        throw new Error(`Static export is missing out/${file}`);
      }
    }
    console.log("Static export ready in out/.");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  if (!process.exitCode) process.exitCode = 1;
} finally {
  if (movedApi) {
    if (existsSync(apiDir)) await rm(apiDir, { recursive: true, force: true });
    await rename(apiBackup, apiDir);
  }
  if (movedProxy) {
    if (existsSync(proxyFile)) await rm(proxyFile, { force: true });
    await rename(proxyBackup, proxyFile);
  }
  await rm(tempDir, { recursive: true, force: true });
}
