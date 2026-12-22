import { eq } from "drizzle-orm";
import { db } from "@/db";
import { projectFiles, projects } from "./schema";

const seedFiles = [
  {
    path: "README.md",
    content: `# Claude Android Harness

An unofficial, provider-agnostic coding workspace designed for a native Android shell. It pairs a resumable agent loop with a PostgreSQL-backed virtual filesystem and human approval for every mutation.

## Architecture

- **Provider adapter** — Anthropic Messages or OpenAI-compatible Chat Completions. The base URL, model, credential, token ceiling, and temperature belong to the selected provider.
- **Tool registry** — read-only inspection runs immediately. Writes, exact patches, and deletes produce diffs and pause the run.
- **Approval gate** — approving resumes the same provider conversation with a real tool result. Rejecting returns an explicit rejection to the model.
- **Run journal** — every model step, token count, tool input, result, and failure is persisted.

## Try a grounded task

1. Ask the agent to audit the approval state machine.
2. Inspect the proposed exact-match patch before approving it.
3. Run the deterministic checks and open the changed file in the editor.
4. Export the session as JSON or Markdown for your records.

## Deliberate boundaries

The virtual repository does not pretend to offer a terminal, Git, an emulator, or package installation. Static checks detect conflict markers, malformed JSON, trailing whitespace, long lines, and missing final newlines. Use desktop CI for compilation and device tests.
`,
  },
  {
    path: "CLAUDE.md",
    content: `# Repository instructions

Read a file before changing it. Keep provider-specific payloads inside the adapter layer. Never persist a plaintext provider key. All filesystem mutations must pass through the approval state machine.

After an edit, run the available static checks and name any validation that remains outside this environment. Prefer narrow patches over full-file rewrites. Public functions should handle malformed provider responses without leaking credentials.
`,
  },
  {
    path: "src/domain/approval.ts",
    content: `export type ApprovalState =
  | "pending"
  | "approved"
  | "rejected"
  | "applied"
  | "failed";

export type Mutation = {
  id: string;
  runId: string;
  callId: string;
  path: string;
  state: ApprovalState;
  diff: string;
};

export function canResolve(mutation: Mutation): boolean {
  return mutation.state === "pending";
}

export function resolveMutation(
  mutation: Mutation,
  decision: "approved" | "rejected",
): Mutation {
  if (!canResolve(mutation)) {
    throw new Error(\`Mutation \${mutation.id} was already resolved\`);
  }
  return { ...mutation, state: decision };
}

export function assertRunResolvable(mutations: Mutation[]): void {
  const unresolved = mutations.filter((mutation) => mutation.state === "pending");
  if (unresolved.length > 0) {
    throw new Error(\`\${unresolved.length} mutation(s) still require a decision\`);
  }
}
`,
  },
  {
    path: "src/agent/tool-registry.ts",
    content: `export type ToolRisk = "read" | "mutation";

export type ToolDefinition = {
  name: string;
  risk: ToolRisk;
  description: string;
};

const registry = new Map<string, ToolDefinition>();

export function registerTool(definition: ToolDefinition): void {
  if (registry.has(definition.name)) {
    throw new Error(\`Duplicate tool: \${definition.name}\`);
  }
  registry.set(definition.name, definition);
}

export function requiresApproval(name: string): boolean {
  const tool = registry.get(name);
  if (!tool) throw new Error(\`Unknown tool: \${name}\`);
  return tool.risk === "mutation";
}

export function toolManifest(): ToolDefinition[] {
  return [...registry.values()].sort((a, b) => a.name.localeCompare(b.name));
}
`,
  },
  {
    path: "src/providers/messages.ts",
    content: `export type ProviderKind = "anthropic" | "openai";

export type ProviderConfig = {
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  credential: string;
};

export function messagesEndpoint(config: ProviderConfig): string {
  const base = config.baseUrl.replace(/\\/$/, "");
  const suffix = config.kind === "anthropic" ? "messages" : "chat/completions";
  return \`\${base}\${base.endsWith("/v1") ? "" : "/v1"}/\${suffix}\`;
}

export function providerHeaders(config: ProviderConfig): Headers {
  const headers = new Headers({ "content-type": "application/json" });
  headers.set("authorization", \`Bearer \${config.credential}\`);
  if (config.kind === "anthropic") {
    headers.set("x-api-key", config.credential);
    headers.set("anthropic-version", "2023-06-01");
  }
  return headers;
}

export function redactCredential(message: string, credential: string): string {
  return credential ? message.split(credential).join("[redacted]") : message;
}
`,
  },
  {
    path: "android/app/src/main/AndroidManifest.xml",
    content: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.INTERNET" />
  <application
    android:allowBackup="false"
    android:label="Pocket Harness"
    android:theme="@style/AppTheme.NoActionBar"
    android:usesCleartextTraffic="false">
    <activity
      android:name=".MainActivity"
      android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode"
      android:exported="true"
      android:launchMode="singleTask">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>
`,
  },
  {
    path: "android/app/src/main/java/app/pocketharness/MainActivity.kt",
    content: `package app.pocketharness

import android.os.Bundle
import com.getcapacitor.BridgeActivity
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod

class MainActivity : BridgeActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    bridge.webView.setBackgroundColor(0xFF0B0C0E.toInt())
  }

  @PluginMethod
  fun workspaceReady(call: PluginCall) {
    val result = com.getcapacitor.JSObject()
    result.put("native", true)
    result.put("sdk", android.os.Build.VERSION.SDK_INT)
    call.resolve(result)
  }
}
`,
  },
  {
    path: "package.json",
    content: `{
  "name": "claude-android-practice-repo",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "check": "tsc --noEmit",
    "test": "node --test tests/*.test.ts"
  },
  "engines": {
    "node": ">=20"
  }
}
`,
  },
  {
    path: "tests/approval.test.ts",
    content: `import assert from "node:assert/strict";
import test from "node:test";
import { resolveMutation, type Mutation } from "../src/domain/approval";

const pending: Mutation = {
  id: "mutation_1",
  runId: "run_1",
  callId: "call_1",
  path: "README.md",
  state: "pending",
  diff: "+A grounded change",
};

test("a pending mutation can be approved", () => {
  assert.equal(resolveMutation(pending, "approved").state, "approved");
});

test("a resolved mutation cannot be resolved twice", () => {
  const approved = resolveMutation(pending, "approved");
  assert.throws(() => resolveMutation(approved, "rejected"), /already resolved/);
});
`,
  },
];

export async function ensureSeed() {
  const [existing] = await db.select().from(projects).where(eq(projects.slug, "claude-android")).limit(1);
  if (existing) return existing;
  const [project] = await db
    .insert(projects)
    .values({
      name: "Claude Android",
      slug: "claude-android",
      rootPath: "/workspace/claude-android",
      description: "A provider-agnostic agent harness with inspectable source, approval gates, and a native Android boundary.",
    })
    .onConflictDoNothing()
    .returning();
  if (!project) {
    const [raced] = await db.select().from(projects).where(eq(projects.slug, "claude-android")).limit(1);
    return raced;
  }
  await db.insert(projectFiles).values(seedFiles.map((file) => ({ ...file, projectId: project.id })));
  return project;
}
