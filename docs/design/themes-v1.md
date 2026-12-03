# Themes v1: Paper, Instrument and Archipelago

**Status:** Approved 30 Nov 2026, as built. Subordinate to [`PRD.md`](../../PRD.md) THEME-1–3 and TRIP-6. Storage and API are in the [technical design](technical-design.md#user-theme). Layout and behaviour stay in [Trip page v1](trip-page-v1.md) and [Atlas v1](atlas-v1.md); this document says only how each theme looks and moves.
**Reference boards:** [`themes/`](themes/) holds static HTML mockups of the dashboard and trip page in Instrument and Archipelago (open them in a browser). They show the look; where they differ from Trip page v1 or Atlas v1 in layout or behaviour, those documents win.

## The three themes

| Theme | Character | Default |
| --- | --- | --- |
| **Paper** | The original look: warm paper, brown ink, vermilion, serif headings, postmark stamp. Its values are the pre-theme tokens, unchanged. | No |
| **Instrument** | A precise, light object: warm light grey, white panels, black type and one orange accent. Apple-style controls (grey segmented controls, white grouped lists with hairline dividers, frosted bars, round buttons) with a few hardware details: physical-looking keys and a dot-matrix display for what is next. | Yes, for new accounts and any account that never chose |
| **Archipelago** | Playful and illustrated: a teal sea, sand-and-green islands, coral flags, cream cards with chunky ink outlines and hard drop shadows. Every day is an island; trips are flags on an ocean globe. | No |

A theme changes colors, type, radii, shadows, illustration and motion. It never changes information, controls, labels, order, addresses or role behaviour (THEME-2).

## How a theme is built

`<html data-theme="paper|instrument|archipelago">`, set on the server (see the technical design), selects one block of tokens in `src/styles/tokens.css`, with `:root` carrying Instrument's tokens as the fallback (for bare error shells rendered without `data-theme`). Components use only role tokens, never a theme's raw values and never `[data-theme]` selectors for color. A component whose art differs by theme (the globe controls, the status card, the day keys, the day panel, the day map `DayMap.module.css`, the trip header actions and cover frame, and the up-next display) may use `:global([data-theme="…"])` in its module for that art only, and canvas code reads the role tokens with `getComputedStyle` and redraws when the theme changes.

### Role tokens

Old names map to roles; every module moves to the role names.

| Role (old name) | Use | Paper | Instrument | Archipelago |
| --- | --- | --- | --- | --- |
| `--surface` (`--paper`) | Page ground only: never a field, well or text-on-ink colour | `#FAF5E8` | `#ECECE8` | `#8ED0D6` |
| `--surface-pattern` (new) | Pattern over the page ground | `none` | `none` | the wave pattern from the boards |
| `--surface-inset` (new) | Inputs, text areas, selects, hover and pressed wells, inset panels | `#FAF5E8` (today's value) | `#F4F4F1` | `#FFFDF8` |
| `--surface-raised` (`--card`) | Cards, panels, dialogs | `#FFFDF6` | `#FFFFFF` | `#FFFDF8` |
| `--rule` (`--line`) | Dividers, decorative borders | `#E4D9BF` | `#DCDCD6` | `#C9DCD8` |
| `--card-outline` (new) | Outline of cards, panels, menus, dialogs, at `--stroke` width | `--rule` | `--rule` | `--ink` |
| `--control-border` (`--ctl`) | Input, select and filter borders (3:1) | `#8E8066` | `#84847E` | `#1F2340` |
| `--ink` | Text, primary buttons, selected pills | `#3A3026` | `#161614` | `#1F2340` |
| `--on-ink` (new) | Text and icons on an `--ink` fill (buttons, selected pills and days, FAB, toast, avatar, skip link) | `#FAF5E8` | `#FFFFFF` | `#FFFDF8` |
| `--ink-2` | Secondary text | `#675C4C` | `#4A4A45` | `#2E3550` |
| `--ink-3` | Small labels, help text, times (4.5:1 on surface and raised) | `#766A55` | `#63635E` | `#3F4560` |
| `--accent` (`--vermilion`) | Fills, markers, selected-day light. Never text (it fails 3:1 in Instrument and Archipelago) | `#DE4F2A` | `#FF5A1F` | `#FF7A5C` |
| `--accent-fill` (new) | Background of a filled accent badge or button that carries text (stop number that needs booking, the Add button) | `#A63615` | `#FF5A1F` | `#FF7A5C` |
| `--on-accent` (new) | Text and icons on `--accent-fill` | `#FFFFFF` | `#161614` | `#1F2340` |
| `--accent-ink` (`--vermilion-ink`) | Accent-coloured text and links, including large display text | `#A63615` | `#B83A0E` | `#8A2C17` |
| `--accent-soft` (`--vermilion-soft`) | Tag and highlight backgrounds | `#F8DACD` | `#FFE3D6` | `#FFE1D8` |
| `--accent-wash` (`--vermilion-wash`) | Row highlight wash | `rgba(222,79,42,.09)` | `rgba(255,90,31,.08)` | `rgba(255,122,92,.14)` |
| `--danger-ink` (new) | Overdue, over budget, delete, errors | `#A63615` | `#B3261E` | `#8E1D16` |
| `--danger-line` (new) | Over-budget bar fill | `#DE4F2A` | `#B3261E` | `#8E1D16` |
| `--danger-soft` (new) | Danger tag background | `#F8DACD` | `#FCE4E1` | `#FFE1DB` |
| `--on-danger` (new) | Text on a `--danger-ink` fill (danger button) | `#FFFFFF` | `#FFFFFF` | `#FFFFFF` |
| `--caution-ink`, `--caution-soft` (new) | Advisories that are not errors (Banner `warn`, AI proposal warnings) | `#A63615` / `#F8DACD` (as today) | `#8A5300` / `#FFF1D6` | `#6A4000` / `#FFEFC9` |
| `--status-ink`, `--status-line`, `--status-soft` (new) | Upcoming and Needs booking tags (text, border, fill) and an upcoming card's status edge | `--accent-ink` / `--accent` / `--accent-soft` (as today) | `--ink` / `--ink` / `#E6E6E1` | `--accent-ink` / `--accent-ink` / `--accent-soft` |
| `--positive` (`--forest`) | Booked fills, dots and the under-budget bar; never text | `#516B55` | `#1F9D55` | `#3E9E5C` |
| `--positive-ink` (new) | Booked and Saved text | `#516B55` | `#187941` | `#1E5632` |
| `--positive-soft` (`--forest-soft`) | Booked tag background | `#DDE6D6` | `#DDF2E5` | `#D7F0DC` |
| `--ticket`, `--ticket-ink`, `--ticket-muted` (`--pass…`) | Flight card | `#DCEBEE` / `#23414B` / `#34525C` | `#F4F4F1` / `#161614` / `#4A4A45` | `#E6F1FC` / `#1F2340` / `#2E3550` |
| `--ticket-edge` (new) | Flight card and info-banner outline | `transparent` | `#C4C4BD` | `--ink` |
| `--globe-ocean-a`, `--globe-ocean-b` (`--ocean-…`) | Globe and day-map water | `#EAF3F4` / `#CBE0E6` | `#FFFFFF` / `#E4E4DF` | `#6CC4D3` / `#2E8FA6` |
| `--globe-land`, `--globe-line` (`--land…`) | Land and coast | `#F4EBD3` / `#CDBE96` | `#D9D9D3` / `#B5B5AE` | `#F3DFA6` / `#1F2340` |
| `--globe-land-style`, `--globe-land-accent` (new) | Globe land texture and Archipelago island green interior | `solid` / `transparent` | `dots` / `transparent` | `islands` / `#6CBF7E` |
| `--globe-marker-style`, `--globe-marker-upcoming`, `--globe-marker-ongoing`, `--globe-marker-past`, `--globe-marker-past-fill`, `--globe-marker-outline` (new) | Globe marker style (`pin` or `flag`), status fills and outlines (all ≥ 3:1 against ocean and land) | `pin` / `--accent` / `--ink` / `--ink-3` / `--surface` / `transparent` | `pin` / `--accent` / `--accent` / `--ink` / `--surface-raised` / `--ink` | `flag` / `#FFD166` / `--accent` / `--ink` / `--surface-raised` / `--ink` |
| `--scrim` | Behind panels | `rgba(58,48,38,.38)` | `rgba(22,22,20,.30)` | `rgba(31,35,64,.35)` |
| `--globe-grid` (new) | Globe graticule | `rgba(90,120,135,.13)` | `rgba(22,22,20,.08)` | `rgba(255,253,248,.35)` |
| `--frost-surface`, `--frost-filter`, `--float-border`, `--float-shadow`, `--status-shadow`, `--header-bg`, `--header-shadow`, `--header-gap` (new) | Instrument frosted globe cards and side-panel bar; floating-card border colour and shadows; non-sticky header tint, shadow and narrow-layout top gap (`@supports (backdrop-filter)` falls back to `--surface-raised` / `none`) | `--surface-raised` / `none` / `--ink` / `--shadow` / `--shadow-sm` / `transparent` / `none` / `0px` | `rgba(255,255,255,.72)` / `blur(24px) saturate(1.6)` / `--card-outline` / `--shadow-float` / `--shadow-float` / `rgba(255,255,255,.72)` / `0 .5px 0 rgba(0,0,0,.12)` / `--space-4` | `--surface-raised` / `none` / `--ink` / `--shadow` / `--shadow` / `transparent` / `none` / `0px` |
| `--wave-layer`, `--wave-drift` (new) | Archipelago drifting sea wave layer on `body::before` (`translate3d` compositor animation, paused 10 s after last interaction via `[data-wave-drift="paused"]`) | `none` / `none` | `none` / `none` | `block` / `--kf-wave-drift 14s linear infinite` |
| `--swatch-paper`, `--swatch-instrument`, `--swatch-archipelago` (new) | The theme switch's swatches, the same in every theme: each theme's most telling pair | cream `#FAF5E8` with brown `#3A3026` | grey `#ECECE8` with black `#161614` and an orange dot | teal `#8ED0D6` with coral `#FF7A5C` |

Paper's `--danger-ink`, `--caution-ink` and `--status-ink` equal its accent ink, as today, so Paper does not change. In Instrument and Archipelago, accent and danger are different colours, so every current use of `--vermilion-ink` must be classed as accent (links, selected text, the highlight) or danger (overdue, over budget, delete, errors) when it is renamed.

Cost colours (`--cost-flight` … `--cost-other`) stay neutral in each theme and never reuse accent, danger or positive. Paper keeps today's values; Instrument uses greys and one slate (`#161614`, `#6E7681`, `#9A9A92`, `#C9C9C0`, `#4A4A45`, `#B5B5AE`); Archipelago uses its illustration pastels (`#7DB8F0`, `#C7B2F0`, `#8FCFC0`, `#FFB55E`, `#C9CDD9`, `#E2D6B8`).

### Type

| Token | Paper | Instrument | Archipelago |
| --- | --- | --- | --- |
| `--font-display` (`--serif`) | Source Serif 4 | Archivo, expanded (`font-stretch: 125%`, `112%` at 600 px and narrower), 800 | Bricolage Grotesque, 800, slightly condensed |
| `--font-body` (`--sans`) | System sans | System UI (San Francisco on Apple), Inter elsewhere | Bricolage Grotesque, 400–700 |
| `--font-data` (`--mono`) | IBM Plex Mono | System monospace (SF Mono, Menlo) | Bricolage Grotesque with tabular figures |
| `--font-code` (new) | IBM Plex Mono | System monospace (`ui-monospace`, SF Mono, Menlo) | System monospace (`ui-monospace`, SF Mono, Menlo) |
| `--font-panel` (new) | `--font-data` | Doto (dot matrix), only for the up-next display numbers and flight codes | `--font-display` |

All fonts are self-hosted through `@fontsource` packages, as today; no request goes to a font service. Because the server knows the active theme (`<html data-theme>`), the root layout emits `<link rel="preload" as="font" type="font/woff2" crossorigin>` only for that theme's display and body/label faces (`Source Serif 4` 700 and `IBM Plex Mono` 400/500 in Paper, `Archivo Variable` in Instrument, `Bricolage Grotesque Variable` in Archipelago), so cold loads start downloading immediately without fetching inactive themes' files. Each web font also pairs with metric-matched fallback `@font-face` declarations (`size-adjust`, `ascent-override`, `descent-override`, `line-gap-override`, scoped to `@fontsource`'s `latin`/`latin-ext` `unicode-range` so arrows and CJK fall straight through to system faces) to prevent line rewraps if a font arrives late. The type scale (`--text-*`) and spacing (`--space-*`) are shared by all themes, so sizes and rhythm stay uniform; Instrument scales display headings down (`--display-scale`) to balance its expanded width. Instrument and Archipelago use sentence case; Paper keeps its small uppercase mono labels. Data (times, prices, dates, counts) uses tabular figures in Instrument and Archipelago (`--body-numeric: tabular-nums` on `body`, plus `.mono`); Paper's `--body-numeric` is `normal`, so its figures stay as they were.

| Token (new) | Paper | Instrument | Archipelago |
| --- | --- | --- | --- |
| `--display-weight` / `--display-weight-sm` / `--display-stretch` / `--display-scale` / `--heading-wrap` (headings, panel/ticket titles, display numbers) | 700 / 600 / 100% / 1 / wrap | 800 / 700 / 125% (112% ≤ 600 px) / 0.78 / balance | 800 / 700 / 92% / 0.82 / balance |
| `--body-numeric` (new; `font-variant-numeric` on `body`) | `normal` | `tabular-nums` | `tabular-nums` |
| `--label-font` / `--label-weight` / `--label-weight-strong` / `--label-transform` / `--label-tracking` / `--label-size` / `--label-min` (the small labels `.mono` and tags draw today) | `--font-data` / 400 / 500 / uppercase / .14em / 11px / 0px | `--font-body` / 600 / 600 / none / 0 / `--text-xs` / `--text-xs` | `--font-body` / 700 / 700 / none / 0 / `--text-xs` / `--text-xs` |
| Tracking scale (`--track-sm`, `--track-md`, `--track-tag`, `--track-sub`, `--track-section`, `--track-hero`) | .06 / .08 / .1 / .12 / .18 / .2 em | `0` | `0` |

Labels are never smaller than `--text-xs` in Instrument and Archipelago, where they lose the capitals that made them legible small.

### Shape and depth

| Token | Paper | Instrument | Archipelago |
| --- | --- | --- | --- |
| Radii `--radius-xs` … `--radius-2xl` | 8 / 12 / 14 / 18 / 20 / 24 px | 8 / 10 / 12 / 14 / 18 / 22 px | 10 / 14 / 16 / 18 / 22 / 28 px |
| `--stroke` (new): card and control outline width | 1px | 1px | 2px |
| `--hairline` / `--hairline-dashed` (new): dividers | 1px solid `--rule` / 1px dashed `--rule` | 0.5px solid `--rule` / `--hairline` | 2px dotted `--rule` / `--hairline` |
| `--card-edge-inset` (new): trip-card status edge inset | `0px` | `0px` | `4px` |
| Checkboxes and radios (`--check-appearance`, `--check-size`, `--check-border`, `--check-bg`, `--check-checked-bg`, `--check-radio-checked-bg`) | native (`auto`) with `accent-color: --ink` | native (`auto`) with `accent-color: --ink` | `none`, 18 px, `--stroke` `--control-border`, `--surface-inset`, `--ink` check/dot |
| `--shadow-panel` (new): side panel | as today | `-10px 0 40px rgba(0,0,0,.12)` | `-6px 0 0 #1F2340` |
| `--shadow` | `0 14px 40px rgba(60,44,20,.10)` | `0 0 0 .5px rgba(0,0,0,.06), 0 1px 2px rgba(0,0,0,.04)` | `0 4px 0 #1F2340` |
| `--shadow-sm` | `0 2px 6px rgba(60,44,20,.06)` | `0 1px 2px rgba(0,0,0,.06)` | `0 3px 0 #1F2340` |
| `--shadow-float` | `0 10px 28px rgba(58,48,38,.32)` | `0 10px 30px rgba(0,0,0,.12)` | `0 6px 0 #1F2340, 0 14px 30px rgba(31,78,94,.22)` |
| Segmented control (`--seg-track`, `--seg-border`, `--seg-pad`, `--seg-gap`, `--seg-radius`, `--seg-item-h`, `--seg-selected-weight`, `--seg-thumb`, `--seg-on-thumb`, `--seg-thumb-radius`, `--seg-thumb-shadow`, `--seg-danger-on-thumb`, `--seg-duration`, `--seg-focus-color`, `--seg-focus-offset`) | `transparent` / `0px solid transparent` / `0px` / `--space-2` / `--radius-pill` / `44px` / `600` / `--ink` / `--on-ink` / `--radius-pill` / `none` / `--danger-soft` / `0s` / `--ink` / `2px` | `rgba(118,118,128,.14)` / `0px solid transparent` / `3px` / `2px` / `--radius-sm` / `--control-h` / `700` / `--surface-raised` / `--ink` / `--radius-xs` / `--shadow-sm` / `--danger-ink` / `--dur-base` / `--ink` / `2px` | `--surface-raised` / `--stroke solid --card-outline` / `3px` / `2px` / `--radius-pill` / `--control-h` / `700` / `--ink` / `--on-ink` / `--radius-pill` / `none` / `--danger-soft` / `--dur-base` / `--seg-on-thumb` / `-4px` |
| Key press (Instrument) | — | `inset 0 -3px 0 #D4D4CE` at rest; pressed moves 1px down and drops to `-1px` | — |

Instrument's frosted material, `rgba(255,255,255,.72)` with `backdrop-filter: blur(24px) saturate(1.6)` (falling back to `--surface-raised` where unsupported), is used only where something actually moves behind it: the cards floating over the globe (status card, globe callout) and the side panel's sticky bar and footer. Menus are opaque `--surface-raised`, because they carry dense small text over busy content. The app header is not sticky, so it keeps the `--header-bg` tint without a blur; a blurred ancestor would also stop the blur of any menu opened inside it.

## Theme art

The layout is the same in every theme ([Trip page v1](trip-page-v1.md), [Atlas v1](atlas-v1.md)); these parts are drawn differently. Each is one component whose art comes from role tokens and, where noted, `:global([data-theme])` rules in its own module.

| Part | Paper | Instrument | Archipelago |
| --- | --- | --- | --- |
| Day keys | Today's tab look: text on the page, the chosen tab underlined in ink | White physical keys (`--shadow-key`), day number in the display face; the chosen key is ink with an orange light that fades on | Small sand-and-green islands on a dotted sea route; the chosen island is raised with a coral flag, its label an ink pill; an empty day is a sandbar |
| Up next card | A paper card with a hairline rule, timing in the display serif | White card, timing and flight codes in Doto (`--font-panel`) in `--accent-ink` and ink | Cream card with an ink outline and a hard shadow, timing in the display face |
| Status card on the globe | Paper card | Frosted card (the frosted material), black **Open today** pill | Cream outlined card, coral **Open today** button |
| Globe | Today's globe | White sphere, land as a dot pattern in ink, orange markers outlined in ink, faint grid | Ocean sphere with sand-and-green land outlined in ink; markers carry small flags (coral ongoing, yellow upcoming) on an ink-outlined base so they read on sea and sand; past trips are rings |
| Day map (`DayMap.module.css`) | Celadon water, parchment land with warm double-line coast, vintage graticule, ink dashed route | Crisp white water, dot-matrix land pattern with hairline coast, orange vector route line | Teal sea with subtle wave pattern, golden-sand coastline and lush green island interior with 2px navy shore, coral/ink dotted trail |
| Header actions | Today's buttons | Round keys with a visible label under each; **Add to itinerary** is the orange key | Chunky pill buttons with an ink outline and a hard shadow; **Add to itinerary** coral |
| Day panel (each day's heading and timeline) | None: the timeline sits on the page as today | White grouped panel, hairline row dividers | Cream panel with an ink outline, dotted row dividers |
| Trip title size | `--display-scale` 1 | 0.78 | 0.82 |

New tokens for this art: `--shadow-key` (Instrument `inset 0 -3px 0 #D4D4CE, 0 1px 2px rgba(0,0,0,.06)`, pressed `--shadow-key-pressed: inset 0 -1px 0 #D4D4CE`, dark-key `--shadow-key-ink` / `--shadow-key-ink-pressed`; others `none`), shared button-press and primary-action tokens (`--button-bg`, `--button-shadow`, `--button-shadow-active`, `--button-shadow-fill`, `--button-shadow-fill-active`, `--button-press`, `--button-press-dur`, `--action-primary-*`), frosted surface and header tokens (`--frost-surface`, `--frost-filter`, `--float-border`, `--float-shadow`, `--status-shadow`, `--header-bg`, `--header-shadow`, `--header-gap`), Up next display size, route-arrow and motion tokens (`--panel-timing-size`, `--route-arrow-text`, `--route-arrow-dot`, `--dur-dot`, `--card-rise-dur`, `--card-rise-ease`, `--pop-ease`), day-panel and timeline tokens (`--day-panel-bg`, `--day-panel-outline`, `--day-panel-border`, `--day-panel-sep-border`, `--day-panel-pad`, `--day-panel-pad-sm`, `--day-panel-shadow`, `--day-panel-gap`, `--day-panel-head-pad`, `--day-panel-head-border`, `--day-panel-sub-mt`, `--day-panel-sub-mb`, `--timeline-*`), globe art tokens (`--globe-land-style`, `--globe-land-accent`, `--globe-marker-style`, `--globe-marker-upcoming`, `--globe-marker-ongoing`, `--globe-marker-past`, `--globe-marker-past-fill`, `--globe-marker-outline`), and shared keyframes `--kf-flag-wave`, `--kf-dot-fade`, and `--kf-wave-drift`. Co-located globe markers prioritize `ongoing > upcoming > past` (so an ongoing trip sharing a point with an upcoming trip renders as a diamond). Labels and wording are the same in every theme (THEME-2): the Up next card says "Leaves in 14 days" everywhere.

## Motion

Motion should feel deliberate and smooth: transform and opacity only, no layout animation, 60 fps on a mid-range phone, nothing that delays use, and all of it off under reduced motion (TRIP-6). Each theme sets the same tokens, so components animate the same way with a different feel.

| Token | Paper | Instrument | Archipelago |
| --- | --- | --- | --- |
| `--ease-out` | `cubic-bezier(.2,.7,.2,1)` | `cubic-bezier(.32,.72,0,1)` (Apple-like) | `cubic-bezier(.2,.8,.2,1)` |
| `--ease-spring` (new) | `--ease-out` | `cubic-bezier(.32,.72,0,1)` | `cubic-bezier(.34,1.56,.64,1)` (a small overshoot) |
| `--dur-fast` / `--dur-base` / `--dur-slow` (new) | 120 / 240 / 380 ms | 100 / 220 / 360 ms | 140 / 280 / 420 ms |

- **Theme switch.** First loads the new theme's display and body faces (waiting at most 400 ms, and starting early when the pointer or focus reaches a choice), so the new look never paints in a fallback font. Then it uses the View Transitions API: a 280 ms crossfade of the whole page, then the globe and day map redraw in the new colours. A transition skipped by a quicker switch, or refused in a hidden tab, is caught and ends silently. Without the API, or under reduced motion, the switch is instant. Nothing re-mounts: panels, focus, scroll and typed text stay.
- **Instrument.** Keys and round buttons press down 1 px in 90 ms and release with `--ease-spring`; the selected day's light fades on (160 ms); segmented controls slide their white thumb (`--seg-duration`, `--ease-out`, transform only); panels slide in with the Apple-like curve. The dot-matrix display changes its text with a quick 3-step dot fade, once.
- **Archipelago.** Buttons dip into their hard shadow on press; the selected island lifts 4 px and its flag waves once; cards settle with a small overshoot; segmented controls slide their ink thumb with `--ease-out` (no overshoot, so it never leaves the track); the sea's wave pattern drifts slowly and, like all looping motion, stops 10 seconds after the last interaction.
- **Paper.** Keeps today's motion (Trip page v1, Motion); segmented controls switch instantly (`--seg-duration: 0s`).

## The switch

- **Settings page (`/settings`, THEME-3):** The theme picker lives in the **Appearance** section of `/settings` (linked from **Settings** in the Account menu), keeping `AppHeader` and `AccountMenu` uncluttered. It is an accessible WAI-ARIA `role="radiogroup"` (`aria-label="Theme"`) of three selectable cards (**Paper**, **Instrument**, **Archipelago**), each showing its theme swatch (`--swatch-paper`, `--swatch-instrument`, `--swatch-archipelago`), name, and concise 1-line description. Arrow keys, Home, and End move and choose with roving tabindex; hover or focus preloads that theme's fonts. Selection is shown with border, wash, radio dot, and weight (never color alone). Choosing one applies it at once and saves it via `PATCH /api/account/theme`. If saving fails, a quiet status toast portaled into `#theme-toast-slot` directly after the picker (falling back to `#header-toast-slot` if the user navigated away) says "Theme changed for this visit, but it couldn't be saved to your account." with **Try again**, never stealing focus or replacing an **Undo** toast, reachable in 1 Tab forward from the picker, and returning focus to the checked theme radio (or Account menu if navigated away) after **Try again**.
- **Segmented controls:** The trip page's Itinerary/Bookings switch and the day map's Outline/Road route switch share `SegmentedControl` (`src/components/ui`): in Paper today's ink pill with no outer track border or padding; in Instrument a grey track (`rgba(118,118,128,.14)`) with a white thumb that slides (`--seg-duration`, `--ease-out`, transform only) under `--shadow-sm`; in Archipelago a cream track with a `--stroke` ink outline, an ink thumb (with an inset focus ring in `--seg-on-thumb` on the selected segment), and `--ease-out` slide.

## Acceptance checks

- Paper preserves the warm paper-and-ink aesthetic across the dashboard, trip page, event panel, trip details, share panel, and `/settings`. (Signed-out pages are Instrument for everyone, THEME-1.)
- In Archipelago every card, panel, control and button has a `--stroke` ink outline; no field or well shows the page's sea colour.
- In each theme, text meets 4.5:1 and control borders 3:1 against their backgrounds, including `--ink-3` on both surfaces and `--on-accent` on `--accent-fill`.
- No module uses a raw colour, a font name or an old token name; `[data-theme]` appears only in `tokens.css` and in the art of the components listed above.
- Switching themes on `/settings` keeps focus and scroll position; a reload and another browser signed in to the same account open in the saved theme with no flash.
- Under reduced motion nothing animates, and the switch is instant.
- Every screen and state in `npm run db:seed:hawaii`, plus `/settings`, renders correctly in all three themes at 390, 768 and 1440 px.
