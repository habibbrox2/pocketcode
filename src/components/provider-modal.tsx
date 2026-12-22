"use client";

import { useEffect, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  CircleAlert,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  PlugZap,
  Trash2,
  X,
} from "lucide-react";
import type { BootstrapDTO, ProviderDTO, ProviderProtocol } from "@/lib/types";

const presets: Array<{
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  note: string;
}> = [
  { name: "Anthropic", protocol: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", note: "Native Messages + tool_use" },
  { name: "OpenAI", protocol: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini", note: "Chat Completions + functions" },
  { name: "OpenRouter", protocol: "openai", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4.5", note: "Gateway with many models" },
  { name: "Ollama / local", protocol: "openai", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5-coder:7b", note: "Loopback means the backend host" },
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

async function responseJSON(response: Response) {
  const data = (await response.json()) as { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`);
  return data;
}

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
  const [busy, setBusy] = useState<"test" | "save" | "delete" | null>(null);
  const [error, setError] = useState("");
  const [testResult, setTestResult] = useState<{ latencyMs: number; reply: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setError("");
    setTestResult(null);
    setForm(provider ? {
      name: provider.name,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      model: provider.model,
      apiKey: "",
      maxTokens: provider.maxTokens,
      temperature: provider.temperature,
    } : emptyForm);
  }, [open, provider]);

  const update = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setTestResult(null);
    setError("");
  };

  const test = async () => {
    setBusy("test");
    setError("");
    setTestResult(null);
    try {
      const response = await fetch("/api/providers/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, providerId: provider?.id }),
      });
      const result = await responseJSON(response) as { latencyMs: number; reply: string };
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
      const response = await fetch(provider ? `/api/providers/${provider.id}` : "/api/providers", {
        method: provider ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, isActive: true }),
      });
      const result = await responseJSON(response) as { provider: ProviderDTO; workspace: BootstrapDTO };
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
      const response = await fetch(`/api/providers/${provider.id}`, { method: "DELETE" });
      const result = await responseJSON(response) as { workspace: BootstrapDTO };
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
            {presets.map((preset) => (
              <button key={preset.name} className={`preset ${form.name === preset.name && form.baseUrl === preset.baseUrl ? "selected" : ""}`} onClick={() => {
                setForm({ ...emptyForm, ...preset, apiKey: "" });
                setError(""); setTestResult(null);
              }}>
                <span>{preset.name.slice(0, 1)}</span><div><strong>{preset.name}</strong><small>{preset.note}</small></div>{form.baseUrl === preset.baseUrl && <Check size={15} />}
              </button>
            ))}
          </div>}
          <div className="form-grid">
            <label><span>Display name</span><input value={form.name} onChange={(event) => update("name", event.target.value)} placeholder="My coding model" /></label>
            <label><span>Protocol</span><div className="select-wrap"><select value={form.protocol} onChange={(event) => update("protocol", event.target.value as ProviderProtocol)}><option value="anthropic">Anthropic Messages</option><option value="openai">OpenAI-compatible</option></select><ChevronDown size={15} /></div></label>
            <label className="full-field"><span>Base URL <small>/v1 is added only when missing</small></span><input value={form.baseUrl} onChange={(event) => update("baseUrl", event.target.value)} spellCheck={false} placeholder="https://your-endpoint.com/v1" /></label>
            <label className="full-field"><span>Model identifier</span><input value={form.model} onChange={(event) => update("model", event.target.value)} spellCheck={false} placeholder="claude-sonnet-4-5" /></label>
            <label className="full-field"><span>API key {provider?.hasKey && <small>saved as {provider.keyHint}; leave blank to keep</small>}</span><div className="key-input"><KeyRound size={16} /><input type="password" value={form.apiKey} onChange={(event) => update("apiKey", event.target.value)} autoComplete="off" placeholder={provider?.hasKey ? "••••••••••••••••" : "Optional for keyless local servers"} /></div></label>
          </div>
          <details className="advanced-settings">
            <summary>Generation limits <ChevronDown size={14} /></summary>
            <div className="form-grid compact">
              <label><span>Max output tokens</span><input type="number" min={128} max={64000} step={128} value={form.maxTokens} onChange={(event) => update("maxTokens", Number(event.target.value))} /></label>
              <label><span>Temperature · {form.temperature.toFixed(1)}</span><input className="range" type="range" min={0} max={2} step={0.1} value={form.temperature} onChange={(event) => update("temperature", Number(event.target.value))} /></label>
            </div>
          </details>
          <div className="security-note"><LockKeyhole size={17} /><p><strong>Server-side credential storage.</strong> New keys are AES-256-GCM encrypted before PostgreSQL storage. Browser responses contain only the last-four hint. Your hosting environment still needs its own access controls.</p></div>
          {error && <div className="inline-result error"><CircleAlert size={17} /><div><strong>Provider request failed</strong><p>{error}</p></div></div>}
          {testResult && <div className="inline-result success"><Check size={17} /><div><strong>Connected in {testResult.latencyMs} ms</strong><p>Model response: {testResult.reply}</p></div></div>}
        </div>
        <footer className="modal-footer">
          {provider ? <button className="danger-button" onClick={remove} disabled={busy !== null}><Trash2 size={15} /> Delete</button> : <span className="test-cost-note">Testing sends one minimal model request.</span>}
          <div><button className="button button-ghost small" onClick={test} disabled={busy !== null || !form.baseUrl || !form.model}>{busy === "test" ? <LoaderCircle className="spin" size={16} /> : <PlugZap size={16} />} Test connection</button><button className="button button-primary small" onClick={save} disabled={busy !== null || !form.name || !form.baseUrl || !form.model}>{busy === "save" ? <LoaderCircle className="spin" size={16} /> : <ArrowRight size={16} />} Save & use</button></div>
        </footer>
      </section>
    </div>
  );
}
