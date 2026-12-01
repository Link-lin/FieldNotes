# Themes v1: Paper, Instrument and Archipelago

**Status:** Approved 30 Nov 2026, being built. Subordinate to [`PRD.md`](../../PRD.md) THEME-1–3 and TRIP-6. Storage and API are in the [technical design](technical-design.md#user-theme). Layout and behaviour stay in [Trip page v1](trip-page-v1.md) and [Atlas v1](atlas-v1.md); this document says only how each theme looks and moves.
**Reference boards:** [`themes/`](themes/) holds static HTML mockups of the dashboard and trip page in Instrument and Archipelago (open them in a browser). They show the look; where they differ from Trip page v1 or Atlas v1 in layout or behaviour, those documents win.

## The three themes

| Theme | Character | Default |
| --- | --- | --- |
| **Paper** | The original look: warm paper, brown ink, vermilion, serif headings, faint grain, postmark stamp. Its values are the pre-theme tokens, unchanged. | No |
| **Instrument** | A precise, light object: warm light grey, white panels, black type and one orange accent. Apple-style controls (grey segmented controls, white grouped lists with hairline dividers, frosted bars, round buttons) with a few hardware details: physical-looking keys and a dot-matrix display for what is next. | Yes, for new accounts and any account that never chose |
| **Archipelago** | Playful and illustrated: a teal sea, sand-and-green islands, coral flags, cream cards with chunky ink outlines and hard drop shadows. Every day is an island; trips are flags on an ocean globe. | No |

A theme changes colors, type, radii, shadows, illustration and motion. It never changes information, controls, labels, order, addresses or role behaviour (THEME-2).

## How a theme is built

`<html data-theme="paper|instrument|archipelago">`, set on the server (see the technical design), selects one block of tokens in `src/styles/tokens.css`. Components use only role tokens, never a theme's raw values and never `[data-theme]` selectors for color. A component whose art differs by theme (the globe, the day map, the day navigator, the up-next display, the cover stamp) may use `:global([data-theme="…"])` in its module for that art only, and canvas code reads the role tokens with `getComputedStyle` and redraws when the theme changes.

### Role tokens

Old names map to roles; every module moves to the role names.

| Role (old name) | Use | Paper | Instrument | Archipelago |
| --- | --- | --- | --- | --- |
| `--surface` (`--paper`) | Page ground | `#FAF5E8` + grain | `#ECECE8` | `#8ED0D6` + wave pattern |
| `--surface-raised` (`--card`) | Cards, panels, dialogs | `#FFFDF6` | `#FFFFFF` | `#FFFDF8` |
| `--rule` (`--line`) | Dividers, decorative borders | `#E4D9BF` | `#DCDCD6` | `#C9DCD8` |
| `--control-border` (`--ctl`) | Input, select and filter borders (3:1) | `#8E8066` | `#84847E` | `#1F2340` |
| `--ink` | Text, primary buttons | `#3A3026` | `#161614` | `#1F2340` |
| `--ink-2` | Secondary text | `#675C4C` | `#4A4A45` | `#2E3550` |
| `--ink-3` | Small labels, help text, times (4.5:1 on surface and raised) | `#766A55` | `#63635E` | `#3F4560` |
| `--accent` (`--vermilion`) | Fills, markers, selected-day light, large display text | `#DE4F2A` | `#FF5A1F` | `#FF7A5C` |
| `--on-accent` (new) | Text and icons on an accent fill | `#FFFFFF` on `--accent-ink` | `#161614` | `#1F2340` |
| `--accent-ink` (`--vermilion-ink`) | Accent-coloured text and links | `#A63615` | `#B83A0E` | `#8A2C17` |
| `--accent-soft` (`--vermilion-soft`) | Tag and highlight backgrounds | `#F8DACD` | `#FFE3D6` | `#FFE1D8` |
| `--accent-wash` (`--vermilion-wash`) | Row highlight wash | `rgba(222,79,42,.09)` | `rgba(255,90,31,.08)` | `rgba(255,122,92,.14)` |
| `--danger-ink` (new) | Overdue, over budget, delete, errors | `#A63615` | `#B3261E` | `#8E1D16` |
| `--danger-soft` (new) | Danger tag background | `#F8DACD` | `#FCE4E1` | `#FFE1DB` |
| `--positive` (`--forest`) | Booked state, under-budget bar | `#516B55` | `#1F9D55` | `#3E9E5C` |
| `--positive-soft` (`--forest-soft`) | Booked tag background | `#DDE6D6` | `#DDF2E5` | `#D7F0DC` |
| `--ticket`, `--ticket-ink`, `--ticket-muted` (`--pass…`) | Flight card | `#DCEBEE` / `#23414B` / `#34525C` | `#F2F2EF` / `#161614` / `#4A4A45` | `#E6F1FC` / `#1F2340` / `#2E3550` |
| `--globe-ocean-a`, `--globe-ocean-b` (`--ocean-…`) | Globe and day-map water | `#EAF3F4` / `#CBE0E6` | `#FFFFFF` / `#E4E4DF` | `#6CC4D3` / `#2E8FA6` |
| `--globe-land`, `--globe-line` (`--land…`) | Land and coast | `#F4EBD3` / `#CDBE96` | `#D9D9D3` / `#B5B5AE` | `#F3DFA6` / `#1F2340` |
| `--scrim` | Behind panels | `rgba(58,48,38,.38)` | `rgba(22,22,20,.30)` | `rgba(31,35,64,.35)` |

Paper's `--danger-ink` equals its accent ink, as today. In Instrument and Archipelago, accent and danger are different colours, so every current use of `--vermilion-ink` must be classed as accent (links, selected text, the highlight) or danger (overdue, over budget, delete, errors) when it is renamed.

Cost colours (`--cost-flight` … `--cost-other`) stay neutral in each theme and never reuse accent, danger or positive. Paper keeps today's values; Instrument uses greys and one slate (`#161614`, `#6E7681`, `#9A9A92`, `#C9C9C0`, `#4A4A45`, `#B5B5AE`); Archipelago uses its illustration pastels (`#7DB8F0`, `#C7B2F0`, `#8FCFC0`, `#FFB55E`, `#C9CDD9`, `#E2D6B8`).

### Type

| Token | Paper | Instrument | Archipelago |
| --- | --- | --- | --- |
| `--font-display` (`--serif`) | Source Serif 4 | Archivo, expanded (`font-stretch: 125%`), 800 | Bricolage Grotesque, 800, slightly condensed |
| `--font-body` (`--sans`) | System sans | System UI (San Francisco on Apple), Inter elsewhere | Bricolage Grotesque, 400–700 |
| `--font-data` (`--mono`) | IBM Plex Mono | System monospace (SF Mono, Menlo) | Bricolage Grotesque with tabular figures |
| `--font-panel` (new) | `--font-data` | Doto (dot matrix), only for the up-next display numbers and flight codes | `--font-display` |

All fonts are self-hosted through `@fontsource` packages, as today; no request goes to a font service. Fonts load only when text uses them, so a person downloads only their theme's files. The type scale (`--text-*`) and spacing (`--space-*`) are shared by all themes, so sizes and rhythm stay uniform; only Archipelago's display headings may use one step larger. Instrument and Archipelago use sentence case; Paper keeps its small uppercase mono labels.

### Shape and depth

| Token | Paper | Instrument | Archipelago |
| --- | --- | --- | --- |
| Radii `--radius-xs` … `--radius-2xl` | 8 / 12 / 14 / 18 / 20 / 24 px | 8 / 10 / 12 / 14 / 18 / 22 px | 10 / 14 / 16 / 18 / 22 / 28 px |
| `--stroke` (new): card and control outline width | 1px | 1px (hairline `0.5px` dividers in lists) | 2px |
| `--shadow` | `0 14px 40px rgba(60,44,20,.10)` | `0 0 0 .5px rgba(0,0,0,.06), 0 1px 2px rgba(0,0,0,.04)` | `0 4px 0 #1F2340` |
| `--shadow-sm` | `0 2px 6px rgba(60,44,20,.06)` | `0 1px 2px rgba(0,0,0,.06)` | `0 3px 0 #1F2340` |
| `--shadow-float` | `0 10px 28px rgba(58,48,38,.32)` | `0 10px 30px rgba(0,0,0,.12)` | `0 6px 0 #1F2340, 0 14px 30px rgba(31,78,94,.22)` |
| Key press (Instrument) | — | `inset 0 -3px 0 #D4D4CE` at rest; pressed moves 1px down and drops to `-1px` | — |

Instrument bars and floating panels use a frosted material: `rgba(255,255,255,.72)` with `backdrop-filter: blur(24px) saturate(1.6)`, falling back to `--surface-raised` where unsupported.

## Motion

Motion should feel deliberate and smooth: transform and opacity only, no layout animation, 60 fps on a mid-range phone, nothing that delays use, and all of it off under reduced motion (TRIP-6). Each theme sets the same tokens, so components animate the same way with a different feel.

| Token | Paper | Instrument | Archipelago |
| --- | --- | --- | --- |
| `--ease-out` | `cubic-bezier(.2,.7,.2,1)` | `cubic-bezier(.32,.72,0,1)` (Apple-like) | `cubic-bezier(.2,.8,.2,1)` |
| `--ease-spring` (new) | `--ease-out` | `cubic-bezier(.32,.72,0,1)` | `cubic-bezier(.34,1.56,.64,1)` (a small overshoot) |
| `--dur-fast` / `--dur-base` / `--dur-slow` (new) | 120 / 240 / 380 ms | 100 / 220 / 360 ms | 140 / 280 / 420 ms |

- **Theme switch.** Uses the View Transitions API: a 280 ms crossfade of the whole page, then the globe and day map redraw in the new colours. Without the API, or under reduced motion, the switch is instant. Nothing re-mounts: panels, focus, scroll and typed text stay.
- **Instrument.** Keys and round buttons press down 1 px in 90 ms and release with `--ease-spring`; the selected day's light fades on (160 ms); segmented controls slide their white thumb (`--dur-base`); panels slide in with the Apple-like curve. The dot-matrix display changes its text with a quick 3-step dot fade, once.
- **Archipelago.** Buttons dip into their hard shadow on press; the selected island lifts 4 px and its flag waves once; cards settle with a small overshoot; the sea's wave pattern drifts slowly and, like all looping motion, stops 10 seconds after the last interaction.
- **Paper.** Keeps today's motion (Trip page v1, Motion).

## The switch

- **Header:** a segmented radio group with each theme's name and a small swatch, between the main navigation and the account button. At 600 px and narrower the header shows only the account button, and the switch lives in the account menu.
- **Account menu:** a **Theme** group with the three choices as radio buttons, each with its swatch.
- Both are labelled "Theme", use arrow keys like any radio group, and show the selected one with shape and weight as well as colour. Choosing one applies it at once and saves it (THEME-3); if saving fails, a toast says "Theme changed for this visit, but it couldn't be saved to your account." with **Try again**.

## Acceptance checks

- Paper looks exactly as the app did before themes: screenshots of the dashboard, trip page, event panel, trip details, share panel, import page and sign-in match the pre-theme build.
- In each theme, text meets 4.5:1 and control borders 3:1 against their backgrounds, including `--ink-3` on both surfaces and `--on-accent` on `--accent`.
- No module uses a raw colour, a font name or an old token name; `[data-theme]` appears only in `tokens.css` and in the art of the components listed above.
- Switching themes keeps the open panel, the day tab, scroll position, focus and typed text; a reload and another browser signed in to the same account open in the saved theme with no flash.
- Under reduced motion nothing animates, and the switch is instant.
- Every screen and state in `npm run db:seed:hawaii` renders correctly in all three themes at 390, 768 and 1440 px.
