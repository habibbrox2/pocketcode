---
name: ui-ux-design
description: PocketCode UI/UX design system for all screens (workspace, standalone chat, native settings screens, landing). Use whenever creating or modifying any screen, component, layout, CSS, theme color, Android chrome/system bars, composer/header, sheet, modal, toast, or responsive behavior — including bug fixes that touch visual layout. Covers design tokens, breakpoints, touch targets, safe areas, component inventory, motion, accessibility, and the hard rules learned from shipped layout bugs.
---

# PocketCode UI/UX Design Skill

Canonical copy of this skill lives at `.agents/skills/ui-ux-design/SKILL.md`
(the `.claude/skills/ui-ux-design/SKILL.md` copy mirrors it). Edit the canonical
file and re-copy. This skill describes the design system **as built** in
`src/app/globals.css`, `src/app/native-screens.css`, and the Android/Capacitor
theme. When this document and the code disagree, the code wins — update this
file in the same PR.

## 1. Design tokens (source of truth: `:root` in `src/app/globals.css`)

Dark-only theme. Never introduce a light theme or a second accent.

| Token | Value | Use |
|---|---|---|
| `--bg` | `#0b0c0e` | App background. Also Android status/nav bar color and Capacitor `backgroundColor`. |
| `--panel` | `#111315` | Raised regions, sidebars |
| `--panel-raised` | `#17191b` | Cards, composer, active rows |
| `--panel-soft` | `#1c1e20` | Subtle fills |
| `--text` | `#f1efe8` | Primary text |
| `--muted` | `#92958f` | Secondary text |
| `--faint` | `#626660` | Tertiary/mono labels only (never body copy) |
| `--line` | `rgba(255,255,255,.09)` | Hairline borders |
| `--line-strong` | `rgba(255,255,255,.16)` | Emphasized borders, inputs |
| `--accent` | `#ff7849` | Primary actions, active states, brand dot |
| `--accent-soft` | `rgba(255,120,73,.13)` | Active fills |
| `--green` / `--red` | `#78d7a0` / `#ff766f` | Success / destructive + error toast |

- Fonts: `--sans` (Inter stack) for UI; `--mono` (SF Mono/Cascadia/Roboto Mono)
  for eyebrow labels, statuses, model names, counters.
- Chrome density is intentionally small: top-bar labels 8–12px, micro-labels
  7–10px mono with letter-spacing. Match the existing density; do not
  introduce large marketing type inside app chrome (landing page excepted).
- Radii: inputs/buttons 7–12px, cards 12–18px, sheets 17–20px top corners,
  pills fully round. Shadows are soft and dark (`0 10px 30px rgba(0,0,0,.18)`),
  never colored glows except the brand dot and focus ring.
- Focus affordance: composer `focus-within` gets accent border + soft ring;
  vendored controls keep their `focus-visible` outlines. Never remove outlines.

## 2. Shells — every entry surface

There are three app shells. **Every overlay a shell can trigger must be
rendered inside that shell's branch** (see Hard Rule 5).

1. **Workspace** (`.workspace-app`, project selected): desktop grid
   `244px minmax(0,1fr) 304px`, header 58px (`#0e1011`), left nav + right
   settings rail. Content height `calc(100dvh - 58px - safe-area-top)`.
2. **Standalone assistant chat** (`.standalone-chat`, no project): column
   layout, own header (`.standalone-chat-head`): brand left
   (mark + "PocketCode" + "Assistant"), actions right (New chat, New
   project, Screens). Composer at bottom; no bottom nav, no drawer.
3. **Native screens** (`MobileScreenHost` → `.native-screen`): full-screen
   takeover layer over either shell — More/Settings, Capabilities, Voice,
   Connectors, Memory, Privacy, Sharing, Licenses, About, Projects,
   Dashboard. Full-screen at ≤760px (`100dvh`, square corners, safe-area top
   padding), centered card sheet above that.

Shared overlays rendered per shell: `MobileScreenHost` (app screens),
`ProviderModal` (provider connect/edit), toasts, approval dock (in chat).

## 3. Breakpoints (use these, do not invent new ones)

| Width | Behavior |
|---|---|
| `≥1180px` | Full desktop shell. |
| `≤1180px` | Slimmer rails (220/270px); unofficial badge hidden. |
| `≤900px` | **Mobile shell.** Header 54px; brand/breadcrumb replaced by menu button + session button; bottom nav 62px + safe-area; side rails hidden, nav drawer slide-over (`min(320px, 88vw)`); touch targets ≥44px; workspace height subtracts header + both safe areas. |
| `≤760px` | Native screens become full-screen (no card chrome). |
| `≤600px` | Compact phone: provider pill capped, composer hint hidden, standalone header buttons icon-only, "Assistant" suffix hidden, provider modal becomes bottom sheet. |
| `≥480px` | Chat control bar single row (model \| mode \| context). Below 480px: model + context on row 1, mode segmented full-width on row 2. |
| `≤480px` | Composer model label hidden (model picker is in the control bar); composer tool buttons 40px. |
| `≤380px` | Native screen rows/quick-grid tighten (`native-quick-grid` 2-col, smaller paddings). |
| `max-height:480px` | Landscape phones: compact control-bar heights (40px buttons). |

Chat control bar (`.chat-control-bar`) is the reference responsive pattern:
CSS grid with `minmax(0,1fr)` columns, truncation inside each cell, segmented
mode control spanning full width on phones. Copy this pattern for new bars.

## 4. Layout hard rules (learned from shipped bugs — violating these caused real device defects)

1. **Budget every row at 320dp.** Sum fixed elements (buttons × touch size +
   gaps + padding) before adding anything. A 6-button composer row +
   send button does not fit 320dp at 44px — so the tools strip scrolls
   horizontally (`.composer-tools { flex:1 1 auto; min-width:0;
   overflow-x:auto }`, scrollbar hidden) and the send button never moves.
   Header action groups must shrink or collapse to icon-only (≤600px)
   before the brand/title gives up its space.
2. **Truncation needs the full chain:** every flex/grid ancestor gets
   `min-width:0`, the truncating node gets `overflow:hidden;
   text-overflow:ellipsis; white-space:nowrap`. A `max-width:48vw`-style
   hard cap on a grid child squeezes siblings — cap by the grid column
   (`minmax(0,1fr)` + `max-width:100%`) instead.
3. **Never ship a className with no CSS.** Grep the class in both CSS files
   before using it. (Incident: standalone toasts used an unstyled `.toast`
   class and rendered as bare clipped text over the nav bar.)
4. **Toasts only via `.app-toast`** (`show` state, `.error` variant) — the
   workspace anchors it bottom-center above the bottom nav; standalone chat
   anchors it under the header because the composer owns the bottom edge.
   Auto-dismiss: success 3.5s, error 7s, with a dismiss button.
5. **Every shell branch renders the overlays it can trigger.** If a button
   in a branch calls `openScreen(...)` or opens the provider modal, that
   branch must render `MobileScreenHost` / `ProviderModal`. (Incident:
   standalone chat trapped users — Settings unreachable.)
6. **Redundant labels hide, they don't squeeze.** If the same information
   exists elsewhere on screen (composer model label vs. control-bar model
   picker), hide it at ≤480px instead of crushing it to a few px.
7. **Test matrix before shipping UI:** 320×568, 360×740, 411×891, short
   landscape (height ≤480px), keyboard open (composer + send still visible
   and reachable), large system font scale. Check both shells (workspace
   and standalone) when the change touches shared chrome.

## 5. Touch, safe areas, keyboard, Android chrome

- **Touch targets ≥44px** on mobile (≤900px): nav buttons, provider pill,
  composer tools/send, control-bar buttons, settings rows. Desktop icon
  buttons are 34px (`.icon-button`); the ≤900px overrides raise them.
- **Safe areas:** use `env(safe-area-inset-*)` on shells — top padding on
  `.workspace-app` / `.standalone-chat` / native screens, bottom on mobile
  bottom nav, composer wrap (fullscreen mode), modal footers and sheets;
  left/right on the mobile header (landscape notch). Heights must subtract
  the same insets (`calc(100dvh - header - inset-top - inset-bottom)`).
  `env()` is 0 on desktop, so this is a no-op in browsers.
- **System bars are always dark.** Native theme `AppTheme.NoActionBarLaunch`
  / `AppTheme.NoActionBar` force `@color/pocket_bg` (`#0B0C0E`) for
  status/nav/window backgrounds with light icons
  (`windowLightStatusBar/NavigationBar=false`; v27 for nav-light, v31 for
  `windowSplashScreenBackground`). Runtime: `NativeRuntime` sets the
  StatusBar plugin to dark style + `#0b0c0e` background, overlays off.
  Never reintroduce light/default bars, and keep `viewportFit: "cover"`
  + `themeColor: "#0b0c0e"` in `src/app/layout.tsx`.
- **Keyboard:** chat column is `flex` with the message list `flex:1;
  min-height:0` and the composer `flex:none` — the composer must stay
  pinned and visible when the keyboard opens; never position it `fixed`
  over the list. Textarea text is 16px (prevents iOS focus zoom).
- **Back behavior (predictive back enabled):** layers close in order —
  chat overlays → provider modal/sheet/menu → nav drawer → app screen →
  tab resets to Chat → double-back exits. New overlays must register in
  `closeTopmostLayer` order and mirror into the screen stack/history.

## 6. Component inventory (reuse before creating)

- **Buttons:** `.button` (primary accent / ghost outline / `.small`),
  `.icon-button` (+ `.small-icon`), `.text-button`, `.nav-new-chat-button`,
  `.send-button` (44px accent square, stop state while busy).
- **Pickers:** `.provider-pill` (dot + name + model, menu `.provider-picker-menu`),
  `.chat-control-button` + `.chat-control-menu` (model/context), searchable
  `.model-picker-menu`. Menus: `min(300px, 100vw - 24px)`, anchored to their
  wrap, max-height with scroll.
- **Mode switch:** vendored `SegmentedControl` (`affectui`, tray variant,
  `size="sm"`; touch height handled by its own media query). Clip it to its
  tray (`.chat-mode-segmented .ui-segc { overflow:hidden }`) so the pill can
  never overflow the track. Edit vendored internals only with care — prefer
  overrides in `globals.css` under the `.chat-mode-segmented` scope.
- **Composer:** `.composer` card (18px radius, textarea, bottom row:
  tools strip + optional model label + send), attachment menu, dictation /
  Jarvis status strips, image-gen panel. Approval replaces the composer
  with `.approval-dock` (slides up, max-height 65–72%).
- **Native screens:** `ScreenHeader` (title + back/close),
  `NativeCard` + `NativeRow` (icon / copy / chevron-or-toggle),
  `native-quick-grid`, `native-search`, `.native-switch` toggles.
  Rows truncate descriptions; chevrons never shrink.
- **Sheets/modals:** provider modal is a centered dialog on desktop, bottom
  sheet ≤900px; standalone project sheet is a bottom sheet (centered ≥640px);
  all sheets/ footers respect `safe-area-inset-bottom`.
- **Feedback:** `.app-toast` (above), `.mobile-bottom-nav` active dot,
  skeleton/loading brand (`.workspace-loading`), inline `.run-error` cards
  with Retry (never a bare error string).

## 7. Interaction & motion

- Preferred transition durations: 150–350ms, ease-out curves
  (`cubic-bezier(.2,.8,.2,1)` for drawers/sheets). Message entry
  `message-in .3s`; toasts fade/slide `.25s/.3s`; approval dock slides up.
- Hover states are desktop-only enhancements; every hover style needs an
  `:active` equivalent for touch (`@media (hover:hover)` guards in vendored
  CSS are the pattern).
- Respect `prefers-reduced-motion`: kill entrance/slide animations
  (precedent: `@media (prefers-reduced-motion:reduce)` in `native-screens.css`).
- Icon buttons always carry `aria-label`; segmented controls and pickers
  carry `aria-haspopup/expanded` and descriptive labels. Status is conveyed
  by text + dot, never color alone.

## 8. Content & copy in chrome

- Microcopy is terse sentence case in controls ("Connect provider",
  "New chat", "All screens & settings"); mono uppercase micro-labels
  (7–10px, `.13–.16em` tracking) for section indices/status only.
- Errors explain + offer recovery in place ("Last run stopped" + Retry,
  toast + dismiss). Never surface raw exception text as the only UI.
- Model/provider names come from live data — always truncate-capable;
  never hardcode widths from sample strings ("agnes-3.0-flash" is long).

## 9. Workflow for UI changes

1. Identify the shell(s) affected (workspace / standalone / native screens)
   and render shared overlays in each.
2. Implement in `globals.css` (app chrome) or `native-screens.css` (native
   screens + standalone) using existing tokens/classes first.
3. Verify locally:
   `npm run typecheck && npm run lint && npm test && npm run build:static`
   (326 tests baseline). Confirm new class names exist in the built CSS.
4. Android resource/theme changes (`res/values*`, manifest) can only be
   fully validated by CI: dispatch `build-apk.yml` on the branch and
   live-watch it to completion (aapt + Kotlin compile).
5. Visual check at the §4.7 matrix sizes (browser device toolbar or the
   preview server), including keyboard-open state for chat surfaces.
6. PR to `main`; merge only after checks pass. Production release is a
   separate manual `release-prod.yml` dispatch from `main` — never release
   unmerged UI code.
