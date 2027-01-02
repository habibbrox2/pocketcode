import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureSeed } from "@/db/seed";
import {
  connectors,
  memories,
  messages,
  projectFiles,
  projects,
  providers,
  runs,
  sessions,
  toolActions,
} from "@/db/schema";
import { createSession } from "./agent";
import {
  actionDTO,
  fileDTO,
  messageDTO,
  projectDTO,
  providerDTO,
  runDTO,
  sessionDTO,
} from "./records";
import type { BootstrapDTO } from "./types";
import { getAppPreferences } from "./preferences-store";
import { connectorDTO } from "./connectors";
import { isCodeSandboxConfigured } from "./codesandbox-sandbox";

export async function getBootstrap(requestedSessionId?: string | null): Promise<BootstrapDTO> {
  const firstProject = await ensureSeed();
  const providerRows = await db.select().from(providers).orderBy(asc(providers.createdAt));
  let sessionRows = await db.select().from(sessions).orderBy(desc(sessions.updatedAt)).limit(40);
  if (!sessionRows.length) {
    // No sessions yet: create one in the first project — or, when there
    // are no projects at all, a project-less standalone chat session
    // (projectId = null) so chat works with no project setup.
    const activeProvider = providerRows.find((provider) => provider.isActive) ?? providerRows[0];
    const created = await createSession(firstProject?.id ?? null, activeProvider?.id);
    sessionRows = [created];
  }
  const projectRows = await db.select().from(projects).orderBy(asc(projects.createdAt));
  const fileRows = await db.select().from(projectFiles).orderBy(asc(projectFiles.path));
  const [preferences, memoryRows, connectorRows] = await Promise.all([
    getAppPreferences(),
    db.select().from(memories).orderBy(asc(memories.createdAt)),
    db.select().from(connectors).orderBy(asc(connectors.createdAt)),
  ]);
  const activeRow =
    sessionRows.find((session) => session.id === requestedSessionId) ?? sessionRows[0] ?? null;

  let activeSession = null;
  if (activeRow) {
    const [messageRows, runRows, pendingRows] = await Promise.all([
      db
        .select()
        .from(messages)
        .where(eq(messages.sessionId, activeRow.id))
        .orderBy(asc(messages.sequence))
        .limit(400),
      db
        .select()
        .from(runs)
        .where(eq(runs.sessionId, activeRow.id))
        .orderBy(desc(runs.startedAt))
        .limit(40),
      db
        .select()
        .from(toolActions)
        .where(and(eq(toolActions.sessionId, activeRow.id), eq(toolActions.status, "pending")))
        .orderBy(asc(toolActions.createdAt)),
    ]);
    activeSession = sessionDTO(activeRow, {
      messages: messageRows.map(messageDTO),
      runs: runRows.map(runDTO),
      pendingActions: pendingRows.map(actionDTO),
    });
  }

  return {
    providers: providerRows.map(providerDTO),
    projects: projectRows.map((project) =>
      projectDTO(project, fileRows.filter((file) => file.projectId === project.id)),
    ),
    sessions: sessionRows.map((session) => sessionDTO(session)),
    activeSession,
    preferences,
    memories: memoryRows.map((memory) => ({
      id: memory.id,
      content: memory.content,
      source: memory.source,
      createdAt: memory.createdAt.toISOString(),
      updatedAt: memory.updatedAt.toISOString(),
    })),
    connectors: connectorRows.map(connectorDTO),
    integrations: {
      codeSandboxConfigured: isCodeSandboxConfigured(preferences.codeSandboxApiKey),
      exaConfigured: Boolean(process.env.EXA_API_KEY?.trim() || preferences.exaApiKey),
      searchApisConfigured: Boolean(
        process.env.BRAVE_API_KEY?.trim() || preferences.braveApiKey
        || process.env.TAVILY_API_KEY?.trim() || preferences.tavilyApiKey
        || process.env.SERPER_API_KEY?.trim() || preferences.serperApiKey
        || process.env.FIRECRAWL_API_KEY?.trim() || preferences.firecrawlApiKey
        || process.env.FIRECRAWL_BASE_URL?.trim() || preferences.firecrawlBaseUrl
        || process.env.SERPAPI_API_KEY?.trim() || preferences.serpapiApiKey
        || process.env.OPENWEATHER_API_KEY?.trim() || preferences.openWeatherApiKey
        || process.env.GIPHY_API_KEY?.trim() || preferences.giphyApiKey
        || process.env.UNSPLASH_ACCESS_KEY?.trim() || preferences.unsplashApiKey,
      ),
      voiceToolsConfigured: Boolean(
        process.env.ELEVENLABS_API_KEY?.trim() || preferences.elevenLabsApiKey
        || process.env.CARTESIA_API_KEY?.trim() || preferences.cartesiaApiKey,
      ),
      sqlConfigured: Boolean(process.env.SQL_TOOLS_CONNECTION_STRING?.trim() || preferences.sqlConnectionString),
      searxngConfigured: Boolean(process.env.SEARXNG_URL?.trim() || preferences.searxngUrl),
    },
  };
}
