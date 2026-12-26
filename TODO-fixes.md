# PocketCode Bug Fixes - v1.2.1

## Issues to Fix

### 1. Projects Screen Won't Open
- **Root cause**: Need to verify `onOpenScreen("projects")` routing works
- **Fix**: Ensure ProjectsScreen is properly rendered via MobileScreenHost

### 2. Voice Features Don't Work  
- **Root cause**: Android WebView lacks `window.speechSynthesis`; `device-speech.ts` falls back to error toast
- **Fix**: Use native DeviceSpeech plugin via Capacitor for Android; keep browser fallback for desktop

### 3. Chat UI Composer - Model Picker Only
- **Current**: Provider picker in composer bottom bar as "Change" button + "Provider name · Model name"
- **Required**: ONLY model picker in composer; provider picker moves to top-right
- **Fix**: 
  - Remove provider switching from composer bottom bar
  - Add provider pill to chat header (top-right) similar to workspace.tsx
  - Keep model selection working per chosen model

### 4. Provider Picker to Top-Right Area
- **Current**: In composer bottom bar
- **Required**: Top-right of screen (chat header area)
- **Fix**: Add provider pill next to the existing header elements in chat-view

### 5. Connector Screen Design Unchanged
- **Requirement**: Keep connector list UI as-is (Gmail, Google Calendar, Google Drive, Google Sheets, Notion, Slack, GitHub)
- **Fix**: Do not modify project-connector-screens.tsx

## Files to Modify

1. `src/components/chat-view.tsx` - Main fixes: model picker, provider relocation, voice
2. `src/lib/device-speech.ts` - Native TTS for Android
3. `src/components/settings-screens.tsx` - Voice screen may need adjustment
4. `src/components/project-connector-screens.tsx` - Leave unchanged

## Implementation Plan

### Phase 1: Voice Fix (device-speech.ts)
- Ensure native DeviceSpeech plugin works on Android
- Keep browser `speechSynthesis` fallback for desktop

### Phase 2: Chat UI Composer Restructure (chat-view.tsx)
- Remove provider switching from composer bottom bar
- Add provider pill to chat header (top-right)
- Keep ONLY model picker in composer
- Ensure model selection works per chosen model

### Phase 3: Verify & Test
- Run typecheck, lint, tests
- Verify build passes
- Live-watch workflow run