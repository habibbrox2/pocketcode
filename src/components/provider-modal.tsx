"use client";

import { useState } from "react";
import {
  ArrowRight,
  Bot,
  Brain,
  Check,
  ChevronDown,
  CircleAlert,
  Cloud,
  Code2,
  Cpu,
  Flame,
  Globe2,
  KeyRound,
  Layers,
  LoaderCircle,
  LockKeyhole,
  PlugZap,
  Plus,
  RefreshCw,
  Server,
  Sparkles,
  Trash2,
  Wind,
  X,
  Zap,
} from "lucide-react";
import type { BootstrapDTO, ProviderDTO, ProviderProtocol } from "@/lib/types";
import { apiFetch, parseApiResponse } from "@/lib/api-client";
import { Button } from "./ui/button";

const presets: Array<{
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  note: string;
  color: string;
  icon: typeof Bot;
}> = [
  { name: "Anthropic", protocol: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", note: "Native Messages + tool_use", color: "#d97757", icon: Brain },
  { name: "OpenAI", protocol: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini", note: "Chat Completions + functions", color: "#10a37f", icon: Sparkles },
  { name: "Agnes AI", protocol: "openai", baseUrl: "https://apihub.agnes-ai.com/v1", model: "agnes-2.0-flash", note: "Text, image & video models · media auto-selects agnes-image/video", color: "#e8590c", icon: Sparkles },
  { name: "Google Gemini", protocol: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash", note: "Gemini API · generous free tier", color: "#4285f4", icon: Globe2 },
  { name: "OpenRouter", protocol: "openai", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4.5", note: "Gateway with many models · free models available", color: "#8b5cf6", icon: Layers },
  { name: "Groq", protocol: "openai", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", note: "Fast hosted inference · generous free tier", color: "#f55036", icon: Zap },
  { name: "Mistral", protocol: "openai", baseUrl: "https://api.mistral.ai/v1", model: "mistral-large-latest", note: "Mistral and Codestral", color: "#ff7000", icon: Wind },
  { name: "DeepSeek", protocol: "openai", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", note: "DeepSeek coding models", color: "#4d6bfe", icon: Bot },
  { name: "xAI Grok", protocol: "openai", baseUrl: "https://api.x.ai/v1", model: "grok-4", note: "Grok model API", color: "#111827", icon: Cpu },
  { name: "Together AI", protocol: "openai", baseUrl: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo", note: "Open model hosting", color: "#0ea5e9", icon: Server },
  { name: "Fireworks AI", protocol: "openai", baseUrl: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/llama-v3p3-70b-instruct", note: "Fast model serving", color: "#ef4444", icon: Flame },
  { name: "Ollama / local", protocol: "openai", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5-coder:7b", note: "Loopback means the backend host", color: "#6b7280", icon: Code2 },
  { name: "LM Studio", protocol: "openai", baseUrl: "http://127.0.0.1:1234/v1", model: "local-model", note: "Local OpenAI-compatible server", color: "#2563eb", icon: Cloud },
];

type Form = {
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  maxTokens: number;
  temperature: number;
};

const emptyForm: Form = {
  name: "Anthropic",
  protocol: "anthropic",
  baseUrl: "https://api.anthropic.com",
  model: "claude-sonnet-4-5",
  apiKey: "",
  maxTokens: 4096,
  temperature: 0.2,
};

export function ProviderModal({
  open,
  provider,
  onClose,
  onSaved,
  onDeleted,
}: {
  open: boolean;
  provider: ProviderDTO | null;
  onClose: () => void;
  onSaved: (provider: ProviderDTO, workspace: BootstrapDTO) => Promise<void>;
  onDeleted: (workspace: BootstrapDTO) => void;
}) {
  const [form, setForm] = useState<Form>(emptyForm);
  const [busy, setBusy] = useState<"test" | "save" | "delete" | "models" | null>(null);
  const [error, setError] = useState("");
  const [testResult, setTestResult] = useState<{ latencyMs: number; reply: string } | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [selectedPresetNames, setSelectedPresetNames] = useState<string[]>([]);
  const [makeActive, setMakeActive] = useState(true);

  // Reset the form when a new editing session opens (render-phase adjustment
  // per React docs instead of syncing props in an effect). Activation is
  // seeded from the provider's current state — editing never silently
  // activates an inactive provider.
  const sessionKey = open ? `provider:${provider?.id ?? "new"}` : null;
  const [activeSession, setActiveSession] = useState<string | null>(null);
  if (sessionKey !== null && sessionKey !== activeSession) {
    setActiveSession(sessionKey);
    setError("");
    setTestResult(null);
    setModels([]);
    setSelectedModels([]);
    setSelectedPresetNames([]);
    setMakeActive(provider?.isActive ?? true);
    setForm(provider ? {
      name: provider.name,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      model: provider.model,
      apiKey: "",
      maxTokens: provider.maxTokens,
      temperature: provider.temperature,
    } : emptyForm);
  }

  const update = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setTestResult(null);
    setError("");
  };

  const fetchModels = async () => {
    setBusy("models");
    setError("");
    try {
      const result = await parseApiResponse<{ models: string[] }>(await apiFetch("/api/providers/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          providerId: provider?.id,
          protocol: form.protocol,
          baseUrl: form.baseUrl,
          apiKey: form.apiKey,
        }),
      }));
      setModels(result.models);
      if (result.models.length && !form.model.trim()) update("model", result.models[0]);
      if (!result.models.length) setError("The provider returned no models. Enter a custom model identifier manually.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not fetch provider models");
    } finally {
      setBusy(null);
    }
  };

  const addCurrentModel = () => {
    const value = form.model.trim();
    if (!value) return;
    setSelectedModels((current) => current.includes(value) ? current : [...current, value]);
  };

  const test = async () => {
    setBusy("test");
    setError("");
    setTestResult(null);
    try {
      const result = await parseApiResponse<{ latencyMs: number; reply: string }>(await apiFetch("/api/providers/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, providerId: provider?.id }),
      }));
      setTestResult(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Connection test failed");
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    setError("");
    try {
      const modelsToSave = !provider && selectedModels.length
        ? Array.from(new Set([form.model.trim(), ...selectedModels].filter(Boolean)))
        : undefined;
      const result = await parseApiResponse<{ provider: ProviderDTO; workspace: BootstrapDTO }>(await apiFetch(provider ? `/api/providers/${provider.id}` : "/api/providers", {
        method: provider ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, isActive: provider ? makeActive : true, ...(modelsToSave ? { models: modelsToSave } : {}) }),
      }));
      await onSaved(result.provider, result.workspace);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save provider");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!provider || !window.confirm(`Delete ${provider.name}? Sessions keep their transcript, but runs tied to this provider are removed.`)) return;
    setBusy("delete");
    setError("");
    try {
      const result = await parseApiResponse<{ workspace: BootstrapDTO }>(await apiFetch(`/api/providers/${provider.id}`, { method: "DELETE" }));
      onDeleted(result.workspace);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete provider");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`modal-layer ${open ? "is-open" : ""}`} aria-hidden={!open}>
      <button className="modal-scrim" onClick={onClose} aria-label="Close provider settings" tabIndex={open ? 0 : -1} />
      <section className="provider-modal" role="dialog" aria-modal="true" aria-label="Connect custom provider">
        <header className="modal-header">
          <div><span className="eyebrow">DIRECT CONNECTION</span><h2>{provider ? "Edit provider" : "Connect custom provider"}</h2></div>
          <button className="icon-button" onClick={onClose} aria-label="Close"><X size={19} /></button>
        </header>
        <div className="provider-modal-body">
          {!provider && <div className="preset-grid">
            {presets.map((preset) => {
              const Icon = preset.icon;
              const isPresetSelected = selectedPresetNames.includes(preset.name);
              return (
                <button key={preset.name} className={`preset ${isPresetSelected ? "selected" : ""} ${form.name === preset.name && form.baseUrl === preset.baseUrl ? "selected" : ""}`} onClick={() => {
                  if (isPresetSelected) {
                    setSelectedPresetNames(selectedPresetNames.filter((n) => n !== preset.name));
                  } else {
                    setSelectedPresetNames([...selectedPresetNames, preset.name]);
                  }
                  setForm({ ...emptyForm, ...preset, apiKey: "" });
                  setModels([]); setSelectedModels([]);
                  setError(""); setTestResult(null);
                }}>
                  <span style={{ background: `${preset.color}1f`, color: preset.color }}><Icon size={15} /></span><div><strong>{preset.name}</strong><small>{preset.note}</small></div>{form.baseUrl === preset.baseUrl && <Check size={15} />}
                </button>
              );
            })}
            {selectedPresetNames.length > 0 && <p>Selected {selectedPresetNames.length} preset{selectedPresetNames.length > 1 ? "s" : ""} — <Button variant="outline" size="sm" onClick={() => { setSelectedPresetNames([]); setForm(emptyForm); setModels([]); setSelectedModels([]); }}>Clear selections</Button></p>}
          </div>}
          <div className="form-grid">
            <label><span>Display name</span><input value={form.name} onChange={(event) => update("name", event.target.value)} placeholder="My coding model" /></label>
            <label><span>Protocol</span><div className="select-wrap"><select value={form.protocol} onChange={(event) => update("protocol", event.target.value as ProviderProtocol)}><option value="anthropic">Anthropic Messages</option><option value="openai">OpenAI-compatible</option></select><ChevronDown size={15} /></div></label>
            <label className="full-field"><span>Base URL <small>/v1 is added only when missing</small></span><input value={form.baseUrl} onChange={(event) => update("baseUrl", event.target.value)} spellCheck={false} placeholder="https://your-endpoint.com/v1" /></label>
            <label className="full-field"><span>Model identifier <small>type a custom ID or fetch the provider list</small></span><div className="model-fetch-row"><input value={form.model} onChange={(event) => update("model", event.target.value)} spellCheck={false} placeholder="claude-sonnet-4-5" list="provider-model-options" /><Button variant="outline" size="sm" type="button" onClick={fetchModels} disabled={busy !== null || !form.baseUrl}>{busy === "models" ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} Fetch models</Button></div><datalist id="provider-model-options">{models.map((model) => <option key={model} value={model} />)}</datalist>{models.length > 0 && <select className="model-select" value={models.includes(form.model) ? form.model : ""} onChange={(event) => update("model", event.target.value)} aria-label="Fetched models"><option value="">{models.length} remote models available — choose one</option>{models.map((model) => <option key={model} value={model}>{model}</option>)}</select>}</label>
            {!provider && <div className="full-field multi-model-field"><span>Multiple custom models <small>save several model IDs as separate provider entries</small></span><div className="model-chips">{selectedModels.map((model) => <button key={model} type="button" onClick={() => setSelectedModels((current) => current.filter((item) => item !== model))} aria-label={`Remove ${model}`}>{model} <X size={11} /></button>)}</div><Button variant="outline" size="sm" type="button" onClick={addCurrentModel} disabled={!form.model.trim() || selectedModels.includes(form.model.trim())}><Plus size={13} /> Add current model</Button></div>}
            <label className="full-field"><span>API key {provider?.hasKey && <small>saved as {provider.keyHint}; leave blank to keep</small>}</span><div className="key-input"><KeyRound size={16} /><input type="password" value={form.apiKey} onChange={(event) => update("apiKey", event.target.value)} autoComplete="off" placeholder={provider?.hasKey ? "••••••••••••••••" : "Optional for keyless local servers"} /></div></label>
          </div>
          <details className="advanced-settings">
            <summary>Generation limits <ChevronDown size={14} /></summary>
            <div className="form-grid compact">
              <label><span>Max output tokens</span><input type="number" min={128} max={64000} step={128} value={form.maxTokens} onChange={(event) => update("maxTokens", Number(event.target.value))} /></label>
              <label><span>Temperature · {form.temperature.toFixed(1)}</span><input className="range" type="range" min={0} max={2} step={0.1} value={form.temperature} onChange={(event) => update("temperature", Number(event.target.value))} /></label>
            </div>
          </details>
          {provider && <label className="provider-active-toggle"><input type="checkbox" checked={makeActive} disabled={provider.isActive} onChange={(event) => setMakeActive(event.target.checked)} /><span>Make this the active provider{provider.isActive && <small> — currently active; activating another provider replaces it</small>}</span></label>}
          <div className="security-note"><LockKeyhole size={17} /><p><strong>Server-side credential storage.</strong> New keys are AES-256-GCM encrypted before PostgreSQL storage. Browser responses contain only the last-four hint. Your hosting environment still needs its own access controls.</p></div>
          {error && <div className="inline-result error"><CircleAlert size={17} /><div><strong>Provider request failed</strong><p>{error}</p></div></div>}
          {testResult && <div className="inline-result success"><Check size={17} /><div><strong>Connected in {testResult.latencyMs} ms</strong><p>Model response: {testResult.reply}</p></div></div>}
        </div>
        <footer className="modal-footer">
          {provider ? <button className="danger-button" onClick={remove} disabled={busy !== null}><Trash2 size={15} /> Delete</button> : <span className="test-cost-note">Testing sends one minimal model request.</span>}
          <div><Button variant="outline" size="sm" onClick={test} disabled={busy !== null || !form.baseUrl || !form.model}>{busy === "test" ? <LoaderCircle className="spin" size={16} /> : <PlugZap size={16} />} Test connection</Button><Button size="sm" onClick={save} disabled={busy !== null || !form.name || !form.baseUrl || !form.model}>{busy === "save" ? <LoaderCircle className="spin" size={16} /> : <ArrowRight size={16} />} {provider ? "Save changes" : "Save & use"}</Button></div>
        </footer>
      </section>
    </div>
  );
}
