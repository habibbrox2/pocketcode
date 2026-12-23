import "dotenv/config";
import { CodeSandbox } from "@codesandbox/sdk";

const apiKey = process.env.CSB_API_KEY?.trim();
if (!apiKey) {
  console.error(
    "CSB_API_KEY is missing. Create an API token at https://codesandbox.io/t/api and add it to a local .env file as CSB_API_KEY=...",
  );
  process.exit(1);
}

const sdk = new CodeSandbox(apiKey);
const sandbox = await sdk.sandboxes.create();
console.log(`Sandbox ID: ${sandbox.id}`);

let client;
try {
  client = await sandbox.connect();
  client.keepActiveWhileConnected(true);
  const output = await client.commands.run('echo "Hello from CodeSandbox"');
  console.log(output);
} catch (error) {
  console.error(`CodeSandbox command failed: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  if (client) {
    client.keepActiveWhileConnected(false);
    await client.disconnect().catch(() => undefined);
    client.dispose();
  }
}
