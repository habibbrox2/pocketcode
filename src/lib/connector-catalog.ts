export const CONNECTOR_CATALOG = [
  { id: "gmail", name: "Gmail", mark: "M", color: "#ea4335", category: "Communication", description: "Draft replies, summarize threads, and search your inbox.", auth: "Google OAuth or a trusted MCP bridge", docs: "https://developers.google.com/gmail/api", interactive: false, oauthSupported: true, source: "official" as const },
  { id: "calendar", name: "Google Calendar", mark: "31", color: "#4285f4", category: "Productivity", description: "Review schedules, coordinate meetings, and inspect upcoming events.", auth: "Google OAuth or a trusted MCP bridge", docs: "https://developers.google.com/calendar/api", interactive: false, oauthSupported: true, source: "official" as const },
  { id: "drive", name: "Google Drive", mark: "D", color: "#f4b400", category: "Files & storage", description: "Search and read workspace documents through an authorized MCP service.", auth: "Google OAuth or a trusted MCP bridge", docs: "https://developers.google.com/drive/api", interactive: false, oauthSupported: true, source: "official" as const },
  { id: "sheets", name: "Google Sheets", mark: "S", color: "#0f9d58", category: "Data & analysis", description: "Read, analyze, and update spreadsheet data with explicit tool calls.", auth: "Google OAuth or a trusted MCP bridge", docs: "https://developers.google.com/sheets/api", interactive: false, oauthSupported: true, source: "official" as const },
  { id: "notion", name: "Notion", mark: "N", color: "#171717", category: "Productivity", description: "Search pages and databases, retrieve blocks, and manage workspace content.", auth: "Notion integration token and MCP endpoint", docs: "https://developers.notion.com/docs/mcp", interactive: true, oauthSupported: true, mcpUrl: "https://mcp.notion.com/mcp", source: "official" as const },
  { id: "slack", name: "Slack", mark: "#", color: "#4a154b", category: "Communication", description: "Search conversations and work with channels through approved remote tools.", auth: "Slack app credentials and MCP endpoint", docs: "https://api.slack.com/mcp", interactive: true, oauthSupported: true, mcpUrl: "https://mcp.slack.com/mcp", source: "official" as const },
  { id: "github", name: "GitHub", mark: "GH", color: "#24292f", category: "Developer tools", description: "Inspect repositories, issues, pull requests, and Actions using GitHub MCP.", auth: "GitHub token or OAuth via the official MCP server", docs: "https://github.com/github/github-mcp-server", interactive: true, oauthSupported: true, mcpUrl: "https://api.githubcopilot.com/mcp/", source: "official" as const },
  { id: "linear", name: "Linear", mark: "L", color: "#5e6ad2", category: "Developer tools", description: "Find issues, projects, cycles, and team workflow context.", auth: "Linear OAuth or personal API key", docs: "https://linear.app/docs/mcp", interactive: true, oauthSupported: true, mcpUrl: "https://mcp.linear.app/mcp", source: "official" as const },
  { id: "sentry", name: "Sentry", mark: "S", color: "#362d59", category: "Developer tools", description: "Investigate issues, stack traces, releases, and project health.", auth: "Sentry authentication token", docs: "https://docs.sentry.io/product/sentry-mcp/", interactive: true, oauthSupported: true, mcpUrl: "https://mcp.sentry.dev/mcp", source: "official" as const },
  { id: "figma", name: "Figma", mark: "F", color: "#f24e1e", category: "Design", description: "Read design context and generate implementation-ready structure.", auth: "Figma access token and supported MCP server", docs: "https://developers.figma.com/docs/figma-mcp-server/", interactive: true, oauthSupported: true, mcpUrl: "https://mcp.figma.com/mcp", source: "official" as const },
  { id: "canva", name: "Canva", mark: "C", color: "#00c4cc", category: "Design", description: "Search and export designs through Canva's authorized integration.", auth: "Canva OAuth", docs: "https://www.canva.dev/docs/connect/", interactive: true, oauthSupported: true, source: "official" as const },
  { id: "stripe", name: "Stripe", mark: "S", color: "#635bff", category: "Commerce & shopping", description: "Inspect customers, products, invoices, and payment integration state.", auth: "Restricted Stripe API key", docs: "https://docs.stripe.com/mcp", interactive: true, oauthSupported: true, mcpUrl: "https://mcp.stripe.com/mcp", source: "official" as const },
  { id: "cloudflare", name: "Cloudflare", mark: "CF", color: "#f6821f", category: "Infrastructure", description: "Inspect Workers, DNS, observability, and account configuration.", auth: "Cloudflare API token", docs: "https://github.com/cloudflare/mcp-server-cloudflare", interactive: true, oauthSupported: true, source: "official" as const },
  { id: "postgres", name: "PostgreSQL", mark: "PG", color: "#336791", category: "Data & analysis", description: "Inspect schemas and run explicitly approved database tools on a separate MCP server.", auth: "A separately secured PostgreSQL MCP deployment", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  // Build-in plugins / skills
  { id: "time", name: "Time & Schedule", mark: "🕐", color: "#6b7280", category: "Automation", description: "Cron-based task scheduling and automation.", auth: "Built-in", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  { id: "reminders", name: "Reminders", mark: "⏰", color: "#6b7280", category: "Automation", description: "Set and manage timed reminders and alerts.", auth: "Built-in", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  { id: "backup", name: "Auto-Backup", mark: "💾", color: "#6b7280", category: "Automation", description: "Scheduled project backups and data protection.", auth: "Built-in", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  // Speech & Audio
  { id: "tts", name: "Text-to-Speech", mark: "S", color: "#8b5cf6", category: "Speech & Audio", description: "Convert text to speech with OpenAI, Azure, or ElevenLabs.", auth: "API Key", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  { id: "stt", name: "Speech-to-Text", mark: "T", color: "#8b5cf6", category: "Speech & Audio", description: "Transcribe audio to text with cloud providers.", auth: "API Key", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  { id: "audio-player", name: "Audio Player", mark: "P", color: "#8b5cf6", category: "Speech & Audio", description: "Play and manage audio files.", auth: "Built-in", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  // Image Generation
  { id: "image-gen", name: "Image Generation", mark: "I", color: "#ec4899", category: "Image Generation", description: "Generate images with GPT-Image-1, Stable Diffusion, Flux, or MCP.", auth: "API Key", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  { id: "image-edit", name: "Image Editing", mark: "E", color: "#ec4899", category: "Image Generation", description: "Edit and refine existing images.", auth: "API Key", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  // Build & Deployment
  { id: "docker", name: "Docker", mark: "D", color: "#38bdf8", category: "Developer tools", description: "Run and manage containers, orchestrate deployments.", auth: "API Key", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  { id: "npm", name: "npm", mark: "N", color: "#cb3837", category: "Developer tools", description: "Access to the npm package registry and tools.", auth: "API Key", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  { id: "vercel", name: "Vercel", mark: "V", color: "#000000", category: "Developer tools", description: "Deploy and host frontend projects on Vercel.", auth: "Token", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
  { id: "netlify", name: "Netlify", mark: "N", color: "#3a6b4c", category: "Developer tools", description: "Deploy static sites and serverless functions.", auth: "Token", interactive: false, oauthSupported: false, docs: undefined, source: "official" as const },
] as const;

export type CatalogEntry = (typeof CONNECTOR_CATALOG)[number];

/** Normalized connector as shown in the Browse directory (curated or fetched remotely). */
export type DirectoryConnector = {
  id: string;
  name: string;
  mark: string;
  color: string;
  category: string;
  description: string;
  auth: string;
  docs?: string;
  interactive: boolean;
  oauthSupported: boolean;
  /** Remote MCP endpoint (streamable HTTP), when known. */
  url?: string;
  /** "official" = curated Claude connector directory; "registry" = fetched from the official MCP Registry. */
  source: "official" | "registry";
};