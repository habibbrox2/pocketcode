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
defined in the `@theme` block of `src/app/globals.css`. The 2026
polish pass added `magic-card`, `shine-border`, `sparkles-text`, and
`marquee` from the same commit, plus a shadcn/ui-style `Button`
(`src/components/ui/button.tsx`, built on the npm packages
`class-variance-authority` and `@radix-ui/react-slot` from
shadcn-ui/ui's foundations).

Installed components and where they are used:

| File | Used for |
|---|---|
| `border-beam.tsx` | Animated light beam on the chat composer border and the landing phone mockup |
| `aurora-text.tsx` | Gradient-animated accent words (landing hero, empty-chat greeting) |
| `blur-fade.tsx` | Staggered fade/blur entrance for empty-chat suggestions |
| `number-ticker.tsx` | Animated counters in the Runs statistics |
| `shimmer-button.tsx` | The empty-chat "Connect a model" call to action |
| `grid-pattern.tsx` | Fading grid backdrop behind the empty-chat greeting |
| `magic-card.tsx` | Cursor-tracking gradient border cards (landing converge cards, Runs stat cards); locally adapted to this app's CSS variables instead of shadcn tokens |
| `shine-border.tsx` | Animated shine edge on the dashboard continue card, the More account card, and the first-project card |
| `sparkles-text.tsx` | Twinkling sparkles around accent headline words (landing hero, empty-chat greeting); local edit drops the imposed `text-6xl` sizing |
| `marquee.tsx` | Infinite provider-name strip on the landing page (`animate-shine`/`animate-marquee` utilities live in the `@theme` block) |

Why Magic UI over other trending libraries found in research
(React Bits ~50k stars, Aceternity, Cult UI, animate-ui): Magic UI is
plain MIT. React Bits and animate-ui are MIT + Commons Clause (no
redistribution of the components), and Aceternity uses its own
license with no public repository — unsuitable to vendor here.
