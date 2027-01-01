# affectUI components (vendored)

Source: <https://github.com/flohoeller/affectui> at commit
`5f44064aa6432b45fbe486bc8f8229504fbeec54` — MIT License
(see `LICENSE-affectui.txt`, © 2026 Florian Höller).

affectUI's own install method is one self-contained `.tsx` file per
component (no Tailwind/animation-library dependency; styles are
injected by the component). Upstream documents two equivalent paths:

```bash
# shadcn registry (writes components/ui/<name>.tsx):
npx shadcn@latest add https://www.affectui.com/r/<name>.json

# or copy the file from the repo's components/ folder (used here):
cp components/<name>-clean.tsx src/components/affectui/<name>.tsx
```

Installed here (the "clean" variants):

| File | Upstream item | Used for |
|---|---|---|
| `tool-call-card.tsx` | Tool Call Card (+ Group) | Tool execution timeline in chat |
| `thinking-loader.tsx` | Thinking Loader | "Working" indicator + "Thought for …" line |
| `code-block.tsx` | Code Block | Fenced code in assistant markdown |
| `message-actions.tsx` | Message Actions | Copy / regenerate / read-aloud under assistant replies |
| `segmented-control.tsx` | Segmented Control | Fast / Reasoning / Direct mode switch |

Theming: the components read `--aui-*` design tokens and switch to
their dark palette under a `.dark` ancestor or `[data-theme="dark"]`.
PocketHarness maps the tokens to its own palette on `.chat-view` in
`src/app/globals.css` and sets `data-theme="dark"` on the chat root.
