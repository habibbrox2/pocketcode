# Magic UI components (vendored)

Source: <https://github.com/magicuidesign/magicui> at commit
`d9bc8c7603c04a8e7a19fdb2573cd33185eec7e8` — plain MIT License
(see `LICENSE-magicui.txt`, © Magic UI).

Magic UI is a React + TypeScript + Tailwind animated-component library
(companion to shadcn/ui). Upstream installs through the shadcn CLI
(`npx shadcn@latest add @magicui/<name>`) or by copying the component
from `apps/www/registry/magicui/` — the copy path is used here, the
same approach as the vendored affectUI folder. Components import from
`motion/react` (the `motion` npm package) and `@/lib/utils` (`cn`,
in `src/lib/utils.ts`); the `animate-aurora`, `animate-shimmer-slide`
and `animate-spin-around` keyframe utilities they reference are
defined in the `@theme` block of `src/app/globals.css`.

Installed components and where they are used:

| File | Used for |
|---|---|
| `border-beam.tsx` | Animated light beam on the chat composer border and the landing phone mockup |
| `aurora-text.tsx` | Gradient-animated accent words (landing hero, empty-chat greeting) |
| `blur-fade.tsx` | Staggered fade/blur entrance for empty-chat suggestions |
| `number-ticker.tsx` | Animated counters in the Runs statistics |
| `shimmer-button.tsx` | The empty-chat "Connect a model" call to action |
| `grid-pattern.tsx` | Fading grid backdrop behind the empty-chat greeting |

Why Magic UI over other trending libraries found in research
(React Bits ~50k stars, Aceternity, Cult UI, animate-ui): Magic UI is
plain MIT. React Bits and animate-ui are MIT + Commons Clause (no
redistribution of the components), and Aceternity uses its own
license with no public repository — unsuitable to vendor here.
