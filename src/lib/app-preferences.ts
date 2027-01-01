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
  inlineVisualizations: boolean;
  fileTools: boolean;
  codeSandbox: boolean;
  networkEgress: boolean;
  toolAccess: "auto" | "on_demand" | "always";
  providerRetry: boolean;
  voicePreset: "rounded" | "buttery" | "airy" | "classy" | "grounded";
  voiceLanguage: string;
  speechRate: number;
  voiceApproval: boolean;
  voiceLocked: boolean;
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
  inlineVisualizations: true,
  fileTools: true,
  codeSandbox: false,
  networkEgress: false,
  toolAccess: "auto",
  providerRetry: true,
  voicePreset: "rounded",
  voiceLanguage: "en-US",
  speechRate: 1,
  voiceApproval: false,
  voiceLocked: false,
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
    "fileTools", "codeSandbox", "networkEgress", "providerRetry", "voiceApproval", "voiceLocked", "liveTranscript",
    "locationMetadata", "shareContextHistory", "memoryEnabled", "sensitiveMemory",
  ] as const;
  for (const key of booleanKeys) if (typeof input[key] === "boolean") next[key] = input[key];
  if (typeof input.exaApiKey === "string" && input.exaApiKey.trim().length <= 128 && !/\s/.test(input.exaApiKey.trim())) {
    next.exaApiKey = input.exaApiKey.trim();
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
