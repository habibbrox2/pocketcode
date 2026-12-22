"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDownToLine, Circle, LoaderCircle, Square, Video, X } from "lucide-react";
import { requestNativeMediaPermissions } from "@/lib/native-media";

export function VideoRecorder({ open, onClose, notify }: { open: boolean; onClose: () => void; notify: (message: string, error?: boolean) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [result, setResult] = useState<Blob | null>(null);
  const [resultUrl, setResultUrl] = useState("");

  const stopStream = () => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  };
  const close = () => {
    if (recorder.current?.state === "recording") recorder.current.stop();
    stopStream(); onClose();
  };
  useEffect(() => {
    if (!open) { stopStream(); return; }
    let cancelled = false;
    setStarting(true); setResult(null); setResultUrl("");
    const begin = async () => {
      try {
        const permissions = await requestNativeMediaPermissions();
        if (permissions.camera !== "granted" || permissions.microphone !== "granted") throw new Error("Camera and microphone permissions are required.");
        if (!navigator.mediaDevices) throw new Error("Media capture is not exposed by this WebView.");
        const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } }, audio: true });
        if (cancelled) { media.getTracks().forEach((track) => track.stop()); return; }
        stream.current = media;
        if (video.current) { video.current.srcObject = media; void video.current.play(); }
      } catch (error) {
        notify(error instanceof Error ? `Camera unavailable: ${error.message}` : "Camera permission is required", true);
      } finally { setStarting(false); }
    };
    void begin();
    return () => { cancelled = true; stopStream(); };
  }, [open]);
  useEffect(() => () => { if (resultUrl) URL.revokeObjectURL(resultUrl); }, [resultUrl]);

  const toggle = () => {
    if (recording) { recorder.current?.stop(); setRecording(false); return; }
    if (!stream.current || typeof MediaRecorder === "undefined") { notify("Video recording is not supported in this browser or WebView.", true); return; }
    chunks.current = [];
    const mimeType = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].find((type) => MediaRecorder.isTypeSupported(type));
    const instance = new MediaRecorder(stream.current, mimeType ? { mimeType } : undefined);
    recorder.current = instance;
    instance.ondataavailable = (event) => { if (event.data.size) chunks.current.push(event.data); };
    instance.onstop = () => {
      const blob = new Blob(chunks.current, { type: instance.mimeType || "video/webm" });
      setResult(blob); setResultUrl(URL.createObjectURL(blob)); stopStream();
    };
    instance.start(500); setRecording(true);
  };
  const download = () => {
    if (!result || !resultUrl) return;
    const anchor = document.createElement("a"); anchor.href = resultUrl; anchor.download = `harness-note-${Date.now()}.webm`; anchor.click();
  };
  if (!open) return null;
  return <div className="video-recorder-layer"><section className="video-recorder"><header><div><span>LOCAL MEDIA</span><h2>Record a video note</h2></div><button onClick={close} aria-label="Close recorder"><X size={20} /></button></header><div className="video-preview">{resultUrl ? <video src={resultUrl} controls playsInline /> : <video ref={video} muted playsInline />}{starting && <span><LoaderCircle className="spin" size={22} /> Requesting camera and microphone…</span>}{!starting && !stream.current && !resultUrl && <span><Video size={25} /> Camera unavailable or permission denied</span>}</div><p>Video notes stay in browser memory until you download them. They are not uploaded to the agent or stored in PostgreSQL.</p><footer>{result ? <><button className="button button-ghost small" onClick={() => { setResult(null); setResultUrl(""); close(); }}>Done</button><button className="button button-primary small" onClick={download}><ArrowDownToLine size={16} /> Download WebM</button></> : <button className={`record-button ${recording ? "recording" : ""}`} onClick={toggle} disabled={starting || !stream.current}>{recording ? <Square size={17} /> : <Circle size={20} />}{recording ? "Stop recording" : "Start recording"}</button>}</footer></section></div>;
}
