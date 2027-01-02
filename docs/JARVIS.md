# Jarvis voice assistant

PocketCode ships a hands-free **Jarvis** mode in chat: say **“Hey Jarvis”**,
then ask a question. Everyday answers (time, date, greeting, joke, help,
stop) run instantly on-device; everything else is sent to your configured
provider in **Assistant (direct) mode** — this app's default general-chat
mode — and the reply is read aloud. Saying **“stop”** (or tapping Stop)
cancels speech immediately and returns to wake-word listening.

## Round 2: follow-ups, chaining, navigation

- **Follow-up window:** for ~12 seconds after Jarvis speaks, just keep
  talking — no “Hey Jarvis” needed. The status pill shows “Ask a follow-up —
  no wake word needed…”.
- **Multi-command utterances:** “what time is it and then tell me a joke”,
  “open voice settings; what is the date”. A plain “and” only splits when
  every part is a local command; chat parts merge into one provider prompt.
- **More instant actions:** “stop listening” / “turn off Jarvis” (turns off
  after a goodbye), “repeat that”, “who are you”, “thanks”, “how is the
  battery”, and navigation — “open files”, “open runs”, “open voice
  settings”, “go to the dashboard”, “open providers”, “open memory”. Tab
  switches (files/runs/settings) unmount the chat screen, so Jarvis pauses
  there; reopen chat and tap the Sparkles button to restart it.

## Enable it

1. **More → Voice and dictation → Jarvis assistant**: turn on
   **Hey Jarvis wake word** (off by default; it's an opt-in microphone
   feature).
2. In **Chat**, tap the **Jarvis (sparkles) button** in the composer tools.
3. Say “Hey Jarvis, …”. The status pill above the composer shows the
   state (listening → awake → thinking → speaking) and live transcript.
   Tap **Stop** (or the Jarvis button again) to turn it off.

Voice language, preset, and speed follow the existing Voice settings;
recognition uses the dictation/voice language.

## How it works

```
listening ──"Hey Jarvis"──▶ awake ──final command──▶ local intent? ──yes──▶ speak answer ──┐
    ▲                        │                     │ no                                   │
    │                        │ 9s timeout          ▼                                      │
    └────────────────────────┴────────────── thinking (provider, direct mode) ──▶ speaking ┘
```

- `src/lib/jarvis-assistant.ts` — pure core: wake-word detection
  (`detectWakeWord`), command classification into instant local intents
  vs provider chat (`parseJarvisCommand`), on-device answers
  (`localJarvisResponse`), and markdown→speech cleanup with sentence
  truncation (`spokenExcerpt`).
- `src/lib/use-jarvis-assistant.ts` — the state machine over the existing
  `useSpeechRecognition` / `device-speech` hooks: continuous recognition
  with auto-restart after silence, recognition **paused while Jarvis
  speaks** (it never hears itself), a 9-second awake timeout that resets
  the recognition session, and STOP handling.
- `src/components/chat-view.tsx` — composer toggle + status pill; Jarvis
  commands are sent via the normal send path in `direct` mode, and the
  assistant reply is spoken through the same voice preset as the
  “read latest” button. Jarvis, dictation, and Live Voice are mutually
  exclusive (starting one stops the others).
- Preference `jarvisWakeWord` (default off) is stored with the other app
  preferences (`src/lib/app-preferences.ts`, Android `LocalStore`).

## Research: GitHub candidates evaluated

Searched GitHub (API, sorted by stars) for Jarvis/voice-assistant repos.
The pattern is consistent across the ecosystem — **wake word → STT →
LLM/provider → TTS → local actions, with confirmation before consequential
actions** — but the popular implementations are standalone desktop/phone
apps (Python/Rust/Tauri/Kotlin, tens of MB) rather than libraries this
Next.js/Capacitor app could install:

| Repo | ★ | License | Why not vendored / what was adopted |
|---|---|---|---|
| [codeWithNitish01/OpenUltron](https://github.com/codeWithNitish01/OpenUltron) | ~6.7k | Apache-2.0 | Windows/Android app (Python+Rust+Kotlin, ~95MB) with screen-control “Pilot” mode. Adopted its wake-word → LLM → TTS loop and ask-before-acting caution. |
| [AnaaySampat/jarvis](https://github.com/AnaaySampat/jarvis) | ~119 | MIT | Android app (Kotlin+Tauri+Rust, ~26MB): “Hey Jarvis” on-device wake service, instant offline everyday commands (torch/timer/volume), multi-command utterances, STOP cancels in-flight requests and speech. Adopted: instant local intents, STOP semantics. |
| [akshayaggarwal99/jarvis-ai-assistant](https://github.com/akshayaggarwal99/jarvis-ai-assistant) | ~695 | MIT | macOS/iOS push-to-talk dictation (Swift/Whisper). PocketCode already had dictation + Live Voice; no code reused. |
| [Priler/jarvis](https://github.com/Priler/jarvis) | ~3k | CC BY-NC-SA | Rust/Tauri offline assistant (Vosk/Rustpotter). **Excluded**: non-commercial ShareAlike license is incompatible with this MIT repo. |
| [yuga-hashimoto/openclaw-assistant](https://github.com/yuga-hashimoto/openclaw-assistant) | ~334 | MIT | Kotlin Android wake-word/system-assistant app. Noted for the Android foreground-service wake-word approach (see Limitations). |
| [ilyssa-software/jarvis](https://github.com/ilyssa-software/jarvis), [ethanplusai/jarvis](https://github.com/ethanplusai/jarvis) | ~2.5k / ~1.1k | none stated | Local desktop assistants (Python). No license = no reuse; patterns only. |

**No code was copied from these projects.** The implementation here is
original code for PocketCode that follows the same architecture, is
credited above, and reuses this app's existing provider chat (any
Anthropic/OpenAI-compatible endpoint, no new API keys) and device TTS.

## Limitations

- Wake-word listening runs **only while Jarvis is toggled on in the chat
  screen** (which keeps the microphone session owned by the page). It is
  not a background/foreground-service listener like the native Android
  apps above; PocketCode's Capacitor shell has no wake-word service.
- Speech recognition depends on the browser/WebView `SpeechRecognition`
  implementation (Chrome/Edge; Android WebView speech recognition is
  device-dependent, same limitation as existing dictation). The composer
  notify explains when it's unavailable.
- Wake detection is transcript-based (“jarvis” heard in recognized text),
  not an on-device keyword spotter — quiet speech may be missed and other
  conversations mentioning “Jarvis” can trigger it. The awake timeout and
  paused-while-speaking recognition keep false triggers short-lived.
- Local intents intentionally never call the provider; anything else is
  a chat message in Assistant mode, subject to the same approval rules
  as typed chat (Assistant mode itself has no tools).
