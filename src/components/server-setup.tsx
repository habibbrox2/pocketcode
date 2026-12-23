"use client";

import Link from "next/link";
import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Cloud, LoaderCircle, Server } from "lucide-react";
import { getApiBase, isLoopbackApiBase, normalizeApiBase, setApiBase, testServerConnection } from "@/lib/api-client";
import { writeServerUrl } from "@/lib/client-preferences";

export function ServerSetup({
  title,
  currentUrl,
  canCancel,
  onCancel,
  onConnected,
}: {
  title: string;
  currentUrl?: string;
  canCancel: boolean;
  onCancel: () => void;
  onConnected: (baseUrl: string) => void;
}) {
  const [value, setValue] = useState(currentUrl ?? getApiBase());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const connect = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const normalized = normalizeApiBase(value);
      if (!normalized) throw new Error("Enter your Pocket Code server URL.");
      if (Capacitor.isNativePlatform() && normalized.startsWith("http://") && !isLoopbackApiBase(normalized)) {
        throw new Error("Android builds require HTTPS unless the server runs on local loopback (http://127.0.0.1).");
      }
      const connected = await testServerConnection(normalized);
      await writeServerUrl(connected);
      setApiBase(connected);
      setBusy(false);
      onConnected(connected);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not connect to the server.");
      setBusy(false);
    }
  };

  return (
    <div className="workspace-fatal server-setup">
      <Server size={30} />
      <h1>{title}</h1>
      <p>
        This app ships the interface locally. Enter the HTTPS address of your running Pocket Code backend to load your
        workspace, providers, and sessions.
      </p>
      <form className="server-setup-form" onSubmit={connect}>
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="https://pocket.example.com"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Pocket Code server URL"
          disabled={busy}
        />
        <button className="button button-primary" type="submit" disabled={busy}>
          {busy ? <LoaderCircle className="spin" size={16} /> : <Cloud size={16} />}
          {busy ? "Checking server…" : "Connect to server"}
        </button>
      </form>
      {error && <p className="server-setup-error" role="alert">{error}</p>}
      {canCancel && <button className="button button-ghost" type="button" onClick={onCancel}>Cancel</button>}
      <Link href="/">Return to overview</Link>
    </div>
  );
}
