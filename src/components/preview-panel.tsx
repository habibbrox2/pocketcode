"use client";

/**
 * Instant in-browser app preview — the Sandpack runtime.
 *
 * Loads @codesandbox/sandpack-client lazily (only when a preview is
 * opened) and boots the hosted CodeSandbox bundler in an iframe with the
 * project's saved files. No API key and no cross-origin-isolation headers
 * needed (unlike WebContainers); fully client-side, so it also works
 * inside the Android WebView. Rebuilds whenever the saved files change.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import type { SandpackTemplate } from "@codesandbox/sandpack-client";
import {
  buildSandpackFiles,
  detectPreviewEntry,
  detectPreviewTemplate,
  type PreviewFile,
  type PreviewTemplate,
} from "@/lib/preview-runtime";

const BUNDLER_TEMPLATES: Record<PreviewTemplate, SandpackTemplate> = {
  react: "create-react-app",
  "react-ts": "create-react-app-typescript",
  vanilla: "static",
  "vanilla-ts": "static",
};

export function PreviewPanel({ files }: { files: PreviewFile[] }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const template = useMemo(() => detectPreviewTemplate(files), [files]);
  const entry = useMemo(() => detectPreviewEntry(files), [files]);
  const sandpackFiles = useMemo(() => buildSandpackFiles(files), [files]);

  useEffect(() => {
    let cancelled = false;
    let destroy: (() => void) | null = null;
    let iframe: HTMLIFrameElement | null = null;
    if (!template || !hostRef.current) return;
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const { loadSandpackClient } = await import("@codesandbox/sandpack-client");
        if (cancelled || !hostRef.current) return;
        iframe = document.createElement("iframe");
        iframe.title = "App preview";
        iframe.className = "preview-frame";
        hostRef.current.replaceChildren(iframe);
        const client = await loadSandpackClient(iframe, {
          files: sandpackFiles,
          template: BUNDLER_TEMPLATES[template],
          ...(entry ? { entry } : {}),
        });
        destroy = () => client.destroy();
        if (cancelled) {
          destroy();
          return;
        }
        setLoading(false);
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : "Preview failed to start");
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      destroy?.();
      iframe?.remove();
    };
  }, [template, entry, sandpackFiles]);

  if (!template) return null;

  return (
    <div className="preview-panel">
      <div className="preview-head">
        <span>Preview · saved files · Sandpack runtime</span>
        {loading && (
          <span className="preview-loading">
            <LoaderCircle size={14} className="spin" /> Starting bundler…
          </span>
        )}
      </div>
      {error ? (
        <div className="preview-error">
          <TriangleAlert size={16} />
          <span>
            {error}. This project may use dependencies or a structure the preview bundler
            doesn’t support — for full builds, enable the CodeSandbox sandbox or Piston
            code execution in Capabilities.
          </span>
        </div>
      ) : (
        <div ref={hostRef} className="preview-host" />
      )}
    </div>
  );
}
