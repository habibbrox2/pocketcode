"use client";

import { useEffect, useState } from "react";
import { AnimatedBurst } from "@/components/animated-burst";

export function AppSplash() {
  const [phase, setPhase] = useState<"show" | "leaving" | "gone">("show");

  useEffect(() => {
    const t1 = window.setTimeout(() => setPhase("leaving"), 950);
    const t2 = window.setTimeout(() => setPhase("gone"), 1500);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, []);

  if (phase === "gone") return null;

  return (
    <div className={`app-splash${phase === "leaving" ? " app-splash-leaving" : ""}`} aria-hidden="true">
      <AnimatedBurst className="app-splash-mark" />
      <p className="app-splash-title">Pocket Code</p>
      <p className="app-splash-sub">Your provider. In your pocket.</p>
    </div>
  );
}
