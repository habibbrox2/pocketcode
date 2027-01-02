"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Braces,
  Check,
  ChevronRight,
  Code2,
  FileCode2,
  Fingerprint,
  KeyRound,
  LockKeyhole,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from "lucide-react";
import { AnimatedBurst } from "@/components/animated-burst";
import { AuroraText } from "./magicui/aurora-text";
import { BorderBeam } from "./magicui/border-beam";
import { MagicCard } from "./magicui/magic-card";
import { Marquee } from "./magicui/marquee";
import { ShimmerButton } from "./magicui/shimmer-button";
import { SparklesText } from "./magicui/sparkles-text";
import { Button } from "./ui/button";

const providerNames = ["Anthropic", "OpenAI", "Google Gemini", "OpenRouter", "Groq", "Mistral", "DeepSeek", "xAI", "Together AI", "Fireworks AI", "Ollama", "LM Studio"];

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export function Landing() {
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const observer = new IntersectionObserver(
      (entries) => entries.forEach((entry) => entry.isIntersecting && entry.target.classList.add("is-visible")),
      { threshold: 0.14 },
    );
    element.querySelectorAll(".reveal-section").forEach((item) => observer.observe(item));
    if (reduced) return () => observer.disconnect();

    let frame = 0;
    const update = () => {
      frame = 0;
      const hero = element.querySelector<HTMLElement>(".hero");
      const device = element.querySelector<HTMLElement>(".hero-device");
      const heroCopy = element.querySelector<HTMLElement>(".hero-copy");
      const glow = element.querySelector<HTMLElement>(".hero-glow");
      const progress = clamp(window.scrollY / Math.max(window.innerHeight * 0.9, 1));
      if (device) {
        device.style.transform = `translate3d(0, ${progress * 150}px, 0) rotateY(${-8 + progress * 19}deg) rotateX(${4 - progress * 7}deg) scale(${1 - progress * 0.1})`;
      }
      if (heroCopy) {
        heroCopy.style.transform = `translate3d(0, ${progress * -54}px, 0)`;
        heroCopy.style.opacity = String(1 - progress * 0.8);
      }
      if (glow) glow.style.transform = `translate3d(0, ${progress * 220}px, 0) scale(${1 + progress * 0.45})`;
      if (hero) hero.style.setProperty("--hero-progress", String(progress));

      const scene = element.querySelector<HTMLElement>(".system-scene");
      if (scene) {
        const rect = scene.getBoundingClientRect();
        const sceneProgress = clamp(-rect.top / Math.max(rect.height - window.innerHeight, 1));
        scene.style.setProperty("--scene-progress", String(sceneProgress));
        scene.querySelectorAll<HTMLElement>(".converge-card").forEach((card) => {
          const x = Number(card.dataset.x ?? 0);
          const y = Number(card.dataset.y ?? 0);
          const remaining = 1 - sceneProgress;
          card.style.transform = `translate3d(${x * remaining}px, ${y * remaining}px, 0) rotate(${Number(card.dataset.r ?? 0) * remaining}deg) scale(${0.88 + sceneProgress * 0.12})`;
          card.style.opacity = String(0.45 + sceneProgress * 0.55);
        });
        const core = scene.querySelector<HTMLElement>(".system-core");
        if (core) core.style.transform = `translate(-50%, -50%) scale(${0.8 + sceneProgress * 0.2}) rotate(${8 - sceneProgress * 8}deg)`;
      }
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div ref={root} className="landing">
      <header className="landing-nav">
        <Link href="/" className="brand" aria-label="Pocket Harness home">
          <span className="brand-mark">P<span /></span>
          <span>POCKET<br />HARNESS</span>
        </Link>
        <div className="nav-center"><span className="status-dot" /> UNOFFICIAL CLAUDE CODE CLIENT</div>
        <Link href="/workspace" className="nav-launch">Launch app <ArrowUpRight size={16} /></Link>
      </header>

      <main>
        <section className="hero">
          <div className="hero-grid" />
          <div className="hero-glow" />
          <div className="orbit orbit-one" /><div className="orbit orbit-two" />
          <div className="hero-inner">
            <div className="hero-copy">
              <div className="hero-eyebrow entrance"><span>01</span> ANDROID-NATIVE AGENT HARNESS</div>
              <h1 aria-label="Your code. Your provider. In your pocket.">
                <span className="title-mask"><span>Your code.</span></span>
                <span className="title-mask"><span>Your provider.</span></span>
                <span className="title-mask accent-title"><span><SparklesText sparklesCount={9} colors={{ first: "#ff9a5c", second: "#ffd29d" }}><AuroraText colors={["#ff7849", "#ffb020", "#ffd29d", "#ff5c39"]}>In your pocket.</AuroraText></SparklesText></span></span>
              </h1>
              <p className="hero-description entrance delay-3">
                A serious Claude Code workspace for Android. Bring any Anthropic or OpenAI-compatible endpoint, inspect every tool call, and approve each change before it touches your project.
              </p>
              <div className="hero-actions entrance delay-4">
                <ShimmerButton onClick={() => router.push("/workspace")} background="#ff7849" shimmerColor="#ffffff" borderRadius="6px" className="gap-2 px-7 py-3.5 text-[13px] font-bold text-[#17110e]">Open the harness <ArrowRight size={18} /></ShimmerButton>
                <Button asChild variant="outline"><Link href="/workspace?setup=1"><KeyRound size={17} /> Connect provider</Link></Button>
              </div>
              <div className="hero-notes entrance delay-5">
                <span><Check size={14} /> No subscription proxy</span>
                <span><Check size={14} /> Keys stay server-side</span>
                <span><Check size={14} /> Human approval gate</span>
              </div>
            </div>

            <div className="device-perspective entrance-device">
              <AnimatedBurst className="hero-burst" />
              <div className="hero-device">
                <BorderBeam size={70} duration={8} colorFrom="#ff7849" colorTo="#ffb020" borderWidth={1.5} />
                <div className="device-highlight" />
                <div className="phone">
                  <div className="phone-top"><span>9:41</span><span className="phone-pill" /><span>5G&nbsp; 87%</span></div>
                  <div className="preview-head">
                    <div><span className="mini-label">WORKSPACE</span><strong>claude-android</strong></div>
                    <span className="preview-live"><i /> LIVE</span>
                  </div>
                  <div className="preview-provider"><span className="provider-glyph">AI</span><div><small>CUSTOM PROVIDER</small><strong>Local coding endpoint</strong></div><ChevronRight size={15} /></div>
                  <div className="preview-chat">
                    <div className="preview-user">Audit the approval gate, then make rejected edits explicit.</div>
                    <div className="preview-thinking"><Sparkles size={13} /><span>Grounding in project files</span><i /><i /><i /></div>
                    <div className="preview-tool"><Search size={14} /><div><strong>search_files</strong><span>approval · 6 matches</span></div><Check size={14} /></div>
                    <div className="preview-tool"><FileCode2 size={14} /><div><strong>read_file</strong><span>src/lib/agent.ts</span></div><Check size={14} /></div>
                    <div className="preview-diff"><span>AWAITING APPROVAL</span><code><b>−</b> state = decision</code><code><em>+</em> state = decision; audit()</code></div>
                  </div>
                  <div className="preview-composer"><span>Ask for a focused change…</span><ArrowUpRight size={16} /></div>
                  <div className="preview-tabs"><span className="active">Chat</span><span>Files</span><span>Runs</span><span>Provider</span></div>
                </div>
                <div className="device-caption"><span>INTERFACE PREVIEW</span><span>CAPACITOR / ANDROID</span></div>
              </div>
            </div>
          </div>
          <a className="scroll-cue" href="#system"><ArrowDown size={15} /> SCROLL TO OPEN THE BLACK BOX</a>
        </section>

        <div className="marquee" aria-hidden="true">
          <div className="marquee-track">
            {[...Array(2)].map((_, dup) => (
              <span key={dup} style={{ display: "contents" }}>
                <span>REAL ANDROID APP</span><span>BUNDLED OFFLINE UI</span><span>SIGNED BUILDS</span><span>PWA READY</span><span>FOSS</span><span>HUMAN-APPROVED TOOLS</span><span>YOUR PROVIDER</span>
              </span>
            ))}
          </div>
        </div>

        <section id="system" className="system-scene">
          <div className="system-sticky">
            <div className="scene-heading reveal-section">
              <span className="section-index">02 / THE HARNESS</span>
              <h2>Not a chat skin.<br /><i>A controlled loop.</i></h2>
              <p>Scroll through the path from intent to an inspectable, reversible decision.</p>
            </div>
            <div className="system-board">
              <div className="system-core"><Braces size={30} /><strong>RESUMABLE<br />RUN STATE</strong><span>PostgreSQL</span></div>
              <MagicCard className="converge-card scene-card-a" data-x={-370} data-y={-170} data-r={-8} gradientFrom="#ff7849" gradientTo="#ffb020" gradientColor="#ff7849" gradientOpacity={0.18} gradientSize={240}><span>01</span><Search size={22} /><h3>Ground</h3><p>List, search, read ranges, and outline real project files.</p></MagicCard>
              <MagicCard className="converge-card scene-card-b" data-x={380} data-y={-160} data-r={7} gradientFrom="#ff7849" gradientTo="#ffb020" gradientColor="#ff7849" gradientOpacity={0.18} gradientSize={240}><span>02</span><Code2 size={22} /><h3>Reason</h3><p>Send grounded tool results back to your chosen model.</p></MagicCard>
              <MagicCard className="converge-card scene-card-c" data-x={-390} data-y={190} data-r={6} gradientFrom="#ff7849" gradientTo="#ffb020" gradientColor="#ff7849" gradientOpacity={0.18} gradientSize={240}><span>03</span><ShieldCheck size={22} /><h3>Approve</h3><p>Pause at mutation boundaries. Review exact diffs.</p></MagicCard>
              <MagicCard className="converge-card scene-card-d" data-x={380} data-y={180} data-r={-6} gradientFrom="#ff7849" gradientTo="#ffb020" gradientColor="#ff7849" gradientOpacity={0.18} gradientSize={240}><span>04</span><Fingerprint size={22} /><h3>Journal</h3><p>Keep calls, outputs, usage, errors, and decisions.</p></MagicCard>
            </div>
            <div className="scene-progress"><span /><small>INTENT → EVIDENCE → ACTION</small></div>
          </div>
        </section>

        <section className="provider-section reveal-section">
          <div className="section-heading">
            <span className="section-index">03 / CUSTOM PROVIDERS</span>
            <h2>Your endpoint.<br />No middleman.</h2>
            <p>Requests go from the server route to the provider you configure. Use a hosted model, an OpenAI-compatible gateway, or a local server reachable from your deployment.</p>
          </div>
          <div className="provider-ledger">
            <article><span className="ledger-number">A</span><div><h3>Anthropic Messages</h3><p>Native <code>tool_use</code> blocks, system prompts, usage, and <code>tool_result</code> continuation.</p></div><code>/v1/messages</code></article>
            <article><span className="ledger-number">O</span><div><h3>OpenAI-compatible</h3><p>Function calling for OpenAI, OpenRouter, LM Studio, Ollama, vLLM, and compatible gateways.</p></div><code>/v1/chat/completions</code></article>
            <article><span className="ledger-number">↗</span><div><h3>Real connection test</h3><p>A minimal paid model request verifies the exact URL, credential, model, response, and latency.</p></div><span className="ledger-status"><i /> VERIFIABLE</span></article>
          </div>
          <Marquee className="provider-marquee" pauseOnHover repeat={2} aria-label="Supported provider endpoints">
            {providerNames.map((name) => <span key={name} className="provider-marquee-chip"><i />{name}</span>)}
          </Marquee>
        </section>

        <section className="native-section">
          <div className="native-visual reveal-section">
            <div className="native-ring ring-a" /><div className="native-ring ring-b" />
            <Smartphone size={76} strokeWidth={1} />
            <span>ANDROID</span>
          </div>
          <div className="native-copy reveal-section">
            <span className="section-index">04 / NATIVE BY DEFAULT</span>
            <h2>Web speed.<br /><i>Android texture.</i></h2>
            <p>The included Capacitor shell loads the same live workspace, with native haptics, dark status-bar integration, safe-area layout, and Android back-friendly navigation.</p>
            <ul>
              <li><Check size={16} /><span><strong>Install today</strong> as a standalone PWA from Chrome.</span></li>
              <li><Check size={16} /><span><strong>Build the shell</strong> in Android Studio using the included Gradle project.</span></li>
              <li><Check size={16} /><span><strong>Keep credentials off-device</strong> with encrypted server-side provider records.</span></li>
            </ul>
            <Link href="/workspace" className="text-link">Enter the live workspace <ArrowUpRight size={17} /></Link>
          </div>
        </section>

        <figure className="banner-figure reveal-section">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/banners/hero-banner-1600x900.png" alt="Pocket Code — real Android app with bundled offline-ready shell" loading="lazy" />
        </figure>

        <section className="boundary-section reveal-section">
          <div><LockKeyhole size={28} /><span className="section-index">05 / HONEST BOUNDARIES</span></div>
          <h2>No phantom terminal.<br />No imaginary tests.</h2>
          <p>The harness never claims to run shell commands, Git, an emulator, or a compiler. Its checks are named and deterministic. Device builds belong in Android Studio or CI—and the interface says so.</p>
          <div className="boundary-tags"><span>MERGE MARKERS</span><span>JSON PARSE</span><span>WHITESPACE</span><span>LINE HYGIENE</span></div>
        </section>

        <section className="final-cta reveal-section">
          <span className="section-index">READY WHEN YOU ARE</span>
          <h2>Put the harness<br /><i>in your hand.</i></h2>
          <p>Connect a provider, open the seeded repository, and give the agent a grounded task.</p>
          <Button asChild size="lg"><Link href="/workspace?setup=1">Connect & start building <ArrowRight size={18} /></Link></Button>
        </section>
      </main>
      <footer className="landing-footer"><span>POCKET HARNESS / 2026</span><span>UNOFFICIAL · PROVIDER-AGNOSTIC · HUMAN-CONTROLLED</span><Link href="/workspace">WORKSPACE <ArrowUpRight size={13} /></Link></footer>
    </div>
  );
}
