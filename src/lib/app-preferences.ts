export type AppPreferences = {
  haptics: boolean;
  fullScreen: boolean;
  appLock: boolean;
  connectorDiscovery: boolean;
  webSearch: boolean;
  exaSearch: boolean;
  exaApiKey: string;
  imageTools: boolean;
  pdfTools: boolean;
  dataTools: boolean;
  searchApiTools: boolean;
  voiceTools: boolean;
  sqlTools: boolean;
  sqlConnectionString: string;
  braveApiKey: string;
  tavilyApiKey: string;
  serperApiKey: string;
  firecrawlApiKey: string;
  serpapiApiKey: string;
  openWeatherApiKey: string;
  giphyApiKey: string;
  unsplashApiKey: string;
  elevenLabsApiKey: string;
  cartesiaApiKey: string;
  searxngUrl: string;
  firecrawlBaseUrl: string;
  inlineVisualizations: boolean;
  fileTools: boolean;
  codeSandbox: boolean;
  codeSandboxApiKey: string;
  pistonRuntime: boolean;
  networkEgress: boolean;
  toolAccess: "auto" | "on_demand" | "always";
  providerRetry: boolean;
  voicePreset: "rounded" | "buttery" | "airy" | "classy" | "grounded";
  voiceLanguage: string;
  speechRate: number;
  voiceApproval: boolean;
  voiceLocked: boolean;
  jarvisWakeWord: boolean;
  dictationLanguage: string;
  liveTranscript: boolean;
  locationMetadata: boolean;
  deviceRegion: string;
  shareContextHistory: boolean;
  memoryEnabled: boolean;
  sensitiveMemory: boolean;
  globalInstructions: string;
};

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  haptics: true,
  fullScreen: false,
  appLock: false,
  connectorDiscovery: true,
  webSearch: false,
  exaSearch: false,
  exaApiKey: "",
  imageTools: false,
  pdfTools: true,
  dataTools: true,
  searchApiTools: false,
  voiceTools: false,
  sqlTools: false,
  sqlConnectionString: "",
  braveApiKey: "",
  tavilyApiKey: "",
  serperApiKey: "",
  firecrawlApiKey: "",
  serpapiApiKey: "",
  openWeatherApiKey: "",
  giphyApiKey: "",
  unsplashApiKey: "",
  elevenLabsApiKey: "",
  cartesiaApiKey: "",
  searxngUrl: "",
  firecrawlBaseUrl: "",
  inlineVisualizations: true,
  fileTools: true,
  codeSandbox: false,
  codeSandboxApiKey: "",
  pistonRuntime: false,
  networkEgress: false,
  toolAccess: "auto",
  providerRetry: true,
  voicePreset: "rounded",
  voiceLanguage: "en-US",
  speechRate: 1,
  voiceApproval: false,
  voiceLocked: false,
  jarvisWakeWord: false,
  dictationLanguage: "auto",
  liveTranscript: true,
  locationMetadata: false,
  deviceRegion: "",
  shareContextHistory: true,
  memoryEnabled: true,
  sensitiveMemory: false,
  globalInstructions: "",
};

export function sanitizePreferences(input: Record<string, unknown>, current: AppPreferences): AppPreferences {
  const next = { ...current };
  const booleanKeys = [
    "haptics", "fullScreen", "appLock", "connectorDiscovery", "webSearch", "exaSearch", "imageTools", "pdfTools", "inlineVisualizations",
    "fileTools", "codeSandbox", "pistonRuntime", "networkEgress", "providerRetry", "voiceApproval", "voiceLocked", "jarvisWakeWord", "liveTranscript",
    "locationMetadata", "shareContextHistory", "memoryEnabled", "sensitiveMemory", "dataTools", "searchApiTools", "voiceTools", "sqlTools",
  ] as const;
  for (const key of booleanKeys) if (typeof input[key] === "boolean") next[key] = input[key];
  const apiKeyFields = [
    "exaApiKey", "braveApiKey", "tavilyApiKey", "serperApiKey", "firecrawlApiKey", "serpapiApiKey",
    "openWeatherApiKey", "giphyApiKey", "unsplashApiKey", "elevenLabsApiKey", "cartesiaApiKey", "codeSandboxApiKey",
  ] as const;
  for (const key of apiKeyFields) {
    const raw = input[key];
    if (typeof raw === "string" && raw.trim().length <= 128 && !/\s/.test(raw.trim())) next[key] = raw.trim();
  }
  for (const key of ["searxngUrl", "firecrawlBaseUrl"] as const) {
    if (typeof input[key] === "string") {
      const candidate = (input[key] as string).trim();
      if (candidate === "") {
        next[key] = "";
      } else if (candidate.length <= 300 && !/\s/.test(candidate)) {
        try {
          const parsed = new URL(candidate);
          if (parsed.protocol === "http:" || parsed.protocol === "https:") next[key] = parsed.toString().replace(/\/$/, "");
        } catch { /* keep current */ }
      }
    }
  }
  if (typeof input.sqlConnectionString === "string") {
    const candidate = input.sqlConnectionString.trim();
    if (candidate.length <= 1024 && !/\s/.test(candidate) && /^postgres(?:ql)?:\/\//.test(candidate)) next.sqlConnectionString = candidate;
  }
  if (["auto", "on_demand", "always"].includes(String(input.toolAccess))) next.toolAccess = input.toolAccess as AppPreferences["toolAccess"];
  if (["rounded", "buttery", "airy", "classy", "grounded"].includes(String(input.voicePreset))) next.voicePreset = input.voicePreset as AppPreferences["voicePreset"];
  if (typeof input.voiceLanguage === "string" && /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(input.voiceLanguage)) next.voiceLanguage = input.voiceLanguage;
  if (typeof input.dictationLanguage === "string" && (input.dictationLanguage === "auto" || /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(input.dictationLanguage))) next.dictationLanguage = input.dictationLanguage;
  if (typeof input.speechRate === "number") next.speechRate = Math.min(2, Math.max(0.5, input.speechRate));
  if (typeof input.globalInstructions === "string" && input.globalInstructions.length <= 12_000) next.globalInstructions = input.globalInstructions;
  if (typeof input.deviceRegion === "string" && input.deviceRegion.length <= 100) next.deviceRegion = input.deviceRegion;
  return next;
}
