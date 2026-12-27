# `corporate-deck` design system

16:9 slides (marp-cli) for **formal corporate & civic decks**. The default
tokens live in `design-system.css` — treat that file as the source of truth; rebrand
per company via the docsmith profile rather than reinventing values. No logo or font
file ships with the template.

## Palette
Ink (graphite) `#2d2a33` · accent (plum) `#6f3f7a` · highlight (rose) `#e0a3b8`, as text
on light `#a3456b` · quiet (stone) `#dcd6d0` · paper `#f7f6f8`. Status: success `#2a6b52`,
danger `#b3262e`. Full shade ramps + gray neutrals live in `design-system.css`.

Tokens are named by role (`--brand-ink`, `--brand-accent`, `--brand-highlight`,
`--brand-quiet`), so a rebrand changes values, not names. The slides mostly read the
numbered shades: when you override a base colour, override the shades in use as well —
`brand-accent-700`, `-500`, `-400`, `-50` and `brand-highlight-700`, `-500`.

Contrast: on light, text takes shade 700 or darker; on ink, `accent-400` or
`highlight-500`. In a diagram, fill boxes with `#dcc0e2`, `#e0a3b8` or `#dcd6d0` under ink
text, and draw thin marks in `#9a66a6` or `#a3456b`.

## Type
Sans = Plus Jakarta Sans (Google Fonts) → system sans; serif = Lora italic (accents/quotes);
mono = JetBrains Mono. Eyebrows are tracked uppercase plum.

## Authoring (marp)
- `###### EYEBROW` → plum tracked-caps eyebrow.
- `# Headline with *accent*` → graphite Bold; `*accent*` becomes Lora-italic plum.
- Pick a layout per slide with `<!-- _class: NAME -->`.

## Slide classes
`cover · bigstat · kpi · pillars · cards3 · agenda · compare2 · split · steps ·
people · versus · timeline · logowall · quote · statement (dark) · closing`, plus
`stack · iconcards · procon`. Card-grid classes turn a markdown list into cards —
each `- **value** text` becomes a card with an emphasised value. `split` floats a
diagram/image beside the content. `versus` styles the first card as "before" (red)
and the last as "after" (success green).

The three shared with `claudecode-deck`:

- `stack` — top/bottom: heading, then a large **centered** figure, then an optional
  caption or `> callout`. Use for a wide diagram (timeline, flow, roadmap).
- `iconcards` — each item becomes a card with a small SVG icon pinned left, title +
  desc beside it: `- ![](/abs/ic-x.svg) **Title** description`. 3-up; `cols2` for 2-up.
- `procon` — a two-card pair tinted success-green (first) / danger-red (last).
- A `> line` on any **non-`quote`** slide renders as a plum-outlined callout box.

## Diagrams
Author **hand-written raw SVG** (no d2/Mermaid/image-gen) and embed it as a
markdown image with an ABSOLUTE path: `![Caption](/abs/diagrams/flow.svg)`. Marp
embeds the SVG via Chrome — no pre-render step. Validate with `rsvg-convert` first.

## Backend
`template.yaml` → `backend: marp-cli`, `theme_name: docsmith-corporate-deck`,
`theme_files: [theme.css]`. `build.py` composes `design-system.css` + `theme.css`
(+ overrides) into one marp theme and renders at 1920×1080px (= 1440×810pt).
Override tokens per-doc via front-matter `overrides.tokens`, or globally via
`~/.docsmith/template/corporate-deck.yaml`.
