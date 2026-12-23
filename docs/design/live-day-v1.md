# Live day v1 — a calmer app built around the day you are actually having

**Status:** Built. How the pages are laid out and what the day does as it happens; [Trip page v1](trip-page-v1.md) has the rest of the pages' behaviour and [Themes v1](themes-v1.md) each theme's look.
**Reference board:** [`live-day/board.html`](live-day/board.html). Open it in a browser. It is the look to match; the numbers in it are deliberate.

## The goal

Plans change while people travel, and the app has to be quicker to use than asking a chat assistant what to do today. An assistant gives you text that you then have to manage. This app has to know the trip and do something with the answer. So:

1. Opening the trip on the road answers "what now, and when do I have to leave?" without scrolling.
2. When the day changes, one or two taps change the plan, the app says exactly what moves, and Undo is always there.
3. Everything else gets quieter, so the first event is near the top of the page.

If a choice is not covered here, pick the one that gets a tired person on a phone to the answer sooner.

## Words

| Say | Not |
| --- | --- |
| Running late, Skip, Something else | Reschedule, Cancel item, Alternatives |
| Booked events stay put | Fixed or held items |
| Event, idea, day | Item, entity, slot |

Buttons are sentence case and say what happens. No exclamation marks. Times are 24-hour, as in the rest of the app.

## Look

The default theme (`instrument`) is reworked. Its id stays, so saved choices keep working. Paper and Archipelago keep their palettes and fonts and take the new layout.

### Tokens for `instrument`

| Role | Value |
| --- | --- |
| `--surface` | `#f3f4f5` |
| `--surface-raised` | `#ffffff` |
| `--surface-inset` | `#ebedef` |
| `--rule` | `#e2e5e8` |
| `--control-border` | `#838a93` |
| `--ink`, `--ink-2`, `--ink-3` | `#14181d`, `#474e57`, `#646b75` |
| `--accent` | `#ff5a1f`: only "now", the selected pin and the route. Other pins are ink, whatever their booking state |
| Map | water `#dbe5ea`, land `#f7f8f8`, parks a soft grey green |
| `--action-primary-*` | ink background, white text |
| `--positive-ink`, `--caution-ink`, `--accent-ink` | `#187941`, `#8a5300`, `#b83a0e` |
| `--shadow` | `0 1px 2px rgba(20,24,29,.04), 0 8px 24px -12px rgba(20,24,29,.10)` |
| `--shadow-float` | `0 2px 6px rgba(20,24,29,.06), 0 24px 48px -16px rgba(20,24,29,.28)` |
| Display type | Archivo, stretch 100%, weight 560, tracking −0.022em |
| Body type | The system font at 400, 500 or 600 only. In-between weights turn into a smeared fake bold |
| Radii | cards 22px, sky card and map 26px, controls fully rounded |

Remove from this theme: the key-shaped inset shadows, Doto dot-matrix type, expanded Archivo, and outlines on buttons that are not form fields. Neutrals that were warm grey (`#ecece8`, `#dcdcd6`, `#161614` and similar), including the map, globe, cost and swatch tokens, move to the cool set above.

### Sky tokens (new, the same in every theme)

Each phase is one `linear-gradient(178deg, …)` token, named `--sky-night`, `--sky-dawn`, `--sky-day`, `--sky-golden`, `--sky-dusk`:

| Phase | Stops |
| --- | --- |
| night | `#0a1220 0%, #14233b 55%, #2a4362 100%` |
| dawn | `#26385e 0%, #6b5c80 48%, #a86d66 80%, #f0bd92 100%` |
| day | `#16476f 0%, #2a648f 46%, #4a7fa3 78%, #cfe0e4 100%` |
| golden | `#2f4a6b 0%, #7c5465 44%, #a4593f 76%, #f6c27f 100%` |
| dusk | `#111d38 0%, #3a3a63 50%, #8a5570 82%, #cf8068 100%` |

Also `--sky-ink` (white), `--sky-ink-2` (`rgba(255,255,255,.86)`), `--sky-glass` (`rgba(9,34,56,.34)`), `--sky-land-1`, `--sky-land-2`. Text sits in the darker upper part of the sky. The lowest text or button must still reach 4.5:1 against the gradient behind it, in all five phases, at 390 and 1440px. Measure it; if the lower part is too light, darken that stop rather than moving the text.

### Shared controls

- **Button:** borderless. `primary` is ink. The default is a soft fill (`--surface-inset`, or `--surface-raised` when it sits on an inset). `quiet` has no fill until hover. Height 36px with a mouse, 44px on touch.
- **Tag:** plain coloured text ("Booked" in green, "Needs booking" in amber), with no outlined pill. Two tags never sit side by side as pills.
- **Segmented control:** soft track, white thumb.
- **App header:** 56px, no rule under it, logo and avatar only.
- **Cards:** white, 22px radius, `--shadow`, no outline.

## Trip page

From top to bottom, at 1440px:

1. **Title row.** A 34px title with a small round back button, one line of facts under it (dates, days, place; add the role only for people who are not the owner). On the right: **Share**, **More**, **Add**. *More* holds Trip details, Export, Show on globe, Recently deleted and anything else that was a button in the old header.
2. **Tabs.** Itinerary, Bookings, Ideas, Prep as text with a 2px ink underline; counts are small superscripts. The cost ("$1,089 planned") sits at the right end and opens Costs. This bar sticks to the top.
3. **Day strip** (Itinerary only). One compact cell per day: weekday, date and a **day shape** (below). "All" comes first. It sticks under the tabs. On phones it scrolls sideways and keeps the chosen day in view; it replaces the native picker.
4. **Two columns.** Left: the sky card when it applies, then the days. Right: the **side place**, 440px, sticky under the tabs, filling the height of the window.

**The side place holds one thing at a time:** the map, an open event, or the AI Planner. Opening an event or the planner replaces the map there, and closing it brings the map back. The title, tabs, day strip and plan do not move, rewrap or get pushed down. It may widen to 500px for an event or the planner. Below 1061px it is a sheet over the page, and a **Map** button in the day strip opens the map.

The map fills its card to the edges. Its controls float on it, small and white. One line at the bottom says "3 stops, 34 km, about 55 min driving", and opens the list of stops with Drive and Walk.

The title row and tabs are identical in all four views, so switching never makes the page jump. On wide windows the back button hangs in the margin, so the title lines up with everything below it. On phones the trip page has no app header; the back button leads home.

Targets at 1440 × 900: the first event is no lower than 320px on an ordinary day, and no lower than 740px when the live sky card shows. At 390 × 844, "what now" and its first button are visible without scrolling.

**Removed:** the six header keys, the Stamp in the header, the Up next card, the Today focus card, the per-row "Open in Google Maps" pill (directions live in the event and the sky card), the floating add button, the second add button in each day, and the long privacy paragraph under the map (it becomes an info button).

**Attention.** Schedule checks and AI drafts become one short button at the end of the facts line: "2 to check, 6 AI drafts". The icon is amber, the text is quiet. It takes no height of its own. It opens in place below the tabs and shows what the two separate bands showed, with the same actions. With nothing to say, it is not there. An empty trip has nothing to check.

**Adding.** One quiet row at the end of each day ("Add to Tuesday"), which is the quick-add field. **Add** in the title row opens the full panel.

**Tonight's stay** is the last line of a day ("Tonight: Outrigger Reef Waikiki"), because that is when it happens.

**An empty trip** shows one card, not one per day: what to do first, with **Plan it with AI**, **Add an event** and **Save an idea**.

**Timeline row.** Time and duration on the left, title and place in the middle, booking state and price on the right, a hairline between rows. Flights are rows too ("LIH → HNL", "Hawaiian Airlines HA 294, arrives 15:50"); the full ticket is in the event. The stop number is a small ink circle in front of the place. Durations read "45 min", "3 h", "1 h 30 min". Prices read "$10", or "about $32" for an estimate. A booking reference is quiet text with a copy icon. Everything on the right shares one edge. The event's menu appears on hover and focus, and always on touch. States:

- *Now:* the time is in `--accent-ink`.
- *Past or done:* `--ink-3` text. Never lower the opacity; it breaks contrast.
- *Skipped:* title struck through, "Skipped" where the place was, and an **Undo skip** action.
- Sunrise, sunset and free time are quiet lines in the order they happen, when the day has a mapped place. Free time reads "Free 08:00 to 18:00"; today it starts from now.

**Day shape.** A 68 × 10 drawing of the day from 06:00 to 24:00 on a hairline: one rounded bar per timed event, as wide as it is long (at least 5px). Grey when past, orange when now, ink otherwise, hollow when skipped. It is decoration: the cell's accessible name carries the date and the number of events.

## The sky card (TRIP-16)

A card showing the sky as it is at the destination right now: gradient from `skyPhase()`, a dotted arc for the day with a dot per timed event, and the sun (or a small moon at night) at the current time. Everything is worked out on the device in `src/shared/sun.ts`.

It uses the same place as the timeline: the first mapped event of the day, then any mapped event in the trip, then the trip's globe point. After sunset it names tomorrow's sunrise. With no coordinates at all, choose the phase from the local hour and leave out sunrise and sunset.

| When | Where it shows | What it says |
| --- | --- | --- |
| Before the trip | Whole trip | "In 12 days", then the first event and its date |
| During, something is on | Whole trip and Today | The event, "Until 16:45, 50 min left", then "Next: Hanalei Dolphin at 19:00. Leave by 18:20." |
| During, something is next | Whole trip and Today | The event, "In 40 min. Leave by 14:15." |
| During, nothing timed left | Whole trip and Today | "The rest of today is open", with ideas that fit |
| After the trip | Whole trip | The trip story (below) |

*Leave by* is the start minus travel time: routed minutes when the map has them, otherwise `estimateTravelMinutes` with "about" in front. With no known place for either end, it is left out. If it is already past, say "Leave now".

Tonight's stay is one quiet line under the card's text ("Tonight: Hanalei Bay Resort"), opening that event.

**Buttons** (owners and editors): **Directions**, **Running late**, **Skip**, **Something else**. While something is on, **Done** takes the place of Skip. Viewers get Directions only. They all work without internet (see below).

When there is an address, **Show to a driver** stands beside Directions. On phones the two share the first row, or Directions takes it alone, and the others share the second.

## When the plan changes (PLAN-11)

All of these use `POST /api/trips/[tripId]/items/replan`, which saves every change or none. Each one updates the page at once, shows a toast with **Undo**, and goes through the queue described in [Without internet](#without-internet-trip-13). If the server refuses a change, the page goes back to how it was and says why.

### Running late

Opens in place inside the sky card, not in a dialog. Choices: **15 min**, **30 min**, **1 hour**. Picking one shows the result straight away from `planDelay()`:

- What moves: "Hāʻena Beach 16:00 → 16:30".
- What stays: "Hanalei Dolphin stays at 19:00 (booked)".
- What no longer works: "You would reach Hanalei Dolphin 20 min late." If `because` is set, offer **Skip Hāʻena Beach instead**, which works the plan out again.
- What no longer fits today: "Night market would run past midnight", with **Move to tomorrow**.
- If nothing has to move: "You have enough slack. Nothing needs to move."

Then **Move 2 events** and **Cancel**. The toast reads "Moved 2 events by up to 30 min".

### Skip, Done, another day

- **Skip** keeps the event, struck through. It no longer counts in planned costs (unless it was paid), reminders, checks, map route, calendar export or "next".
- **Done** marks it finished early, and the card goes on to what is next.
- **Do it another day** is in the event's menu: pick a day of the trip, keep the time.
- A skipped or done event that gets a new date or time is back in the plan.

### Something else

A sheet titled "You have 1 h 50 min before Hanalei Dolphin" (or "The rest of today is open"):

1. **From your ideas:** up to three that fit (`ideasThatFit`), each with its length and **Do this now**, which places it at `nextStartTime()`. If it takes the place of the next event, ask "Skip Waimea Canyon?" with both answers one tap away.
2. **Pick for us:** chooses one of the ideas that fit, weighted by stars, with a short shuffle (under 900ms; no shuffle under reduced motion). The result can be placed or picked again. Hidden with fewer than two ideas.
3. **What did you do instead?** One text field that logs an event at the current time, marked done.
4. **Ask for options:** opens the AI Planner with a written question about the open time. Only when AI is set up.

### Swap two days (PLAN-12)

In a day's menu: "Swap with another day". Choose the day and see the result first. Events that are not booked trade dates and keep their times. Flights, stays and booked events do not move, and overlaps with them are listed. One **Swap days** button, one Undo. The rule is a pure function in `src/shared/live-day.ts`, with tests.

## Ask bar (TRIP-17)

A floating, solid bar at the bottom, centred on the plan column and at most 580px wide, so it never covers the side place (on phones: full width less the margins, above the safe area): a **+** that opens Add, the field "Ask anything, or say what changed", and a send button. Sending opens the AI Planner with that message already sent. With the field focused and empty, it offers three suggestions that fit the moment, for example "We're running an hour late", "Find dinner near our next stop", "It's raining, swap something".

- Hidden while the AI Planner, a panel or a dialog is open, in print, and for viewers.
- Without AI set up, the field becomes a search over the trip (the command palette) and says "Search this trip". It never offers something that will fail.
- The page has enough bottom padding that the bar never covers the last row.

**What the AI knows (CHAT-13).** Its context gains the current local time, what is on now and next, open minutes until the next event, which events stay put because they are booked or flights, and what was done or skipped. It also gets short guidance for the road: answer first, one or two options, respect booked events, and stage the change instead of describing it. It is not told where the device is. It is given the forecast (TRIP-20) with the time it was read, and says it is a forecast. It is given listed opening hours (PLAN-13), and says they can be out of date. Where there is no forecast or no listing, it must not imply that it knows.

**Understood on the device.** A few simple sentences are answered at once, without the AI, online or not. `src/shared/quick-commands.ts` is a pure function from the text and the current day to one of the results below, with tests.

| Someone types | What happens |
| --- | --- |
| "running 30 min late", "we're an hour behind", "30 minutes late" | Opens Running late with that delay worked out, to confirm. Without an amount, it opens on the three choices |
| "skip the museum", "skip dinner" | One open event today matches: skips it, with Undo. Several match: asks which. None matches: treated as not understood |
| "done", "done with the beach", "we finished lunch" | The same, marked done. "Done" alone means what is on now |
| "what's next", "where are we going next" | Says the next event, when to leave, and offers Directions |
| "where are we staying", "hotel" | Says tonight's stay, and offers Directions and the booking reference |
| "will it rain", "what's the weather" | Says the rest of today, and tomorrow's high, low and rain. With no forecast: treated as not understood |

- The whole sentence has to fit the pattern. "Skip the museum and find us lunch" or "should we skip the museum?" is not a command and goes to the AI.
- Words are matched against the titles and places of today's open events, ignoring accents, case and "the". A booked event is never skipped from a sentence without asking first.
- The answer shows in place above the bar, in the app's own words, not as an AI message.
- Not understood: with AI and a connection, it goes to the AI Planner. Otherwise it is a search of the trip.

## Weather (TRIP-20)

Rain is the most common reason a day changes. A weather app says it will rain; this app knows the plan, so it says which event the rain falls on and what to do instead.

### What it says

| Where | What |
| --- | --- |
| Sky card, on the trip page and the dashboard | One line: "24°C, partly cloudy. Rain likely 15:00 to 17:00." While it rains: "24°C, drizzle until about 17:00." When it falls on something outdoors: "Rain likely 15:00 to 17:00, during Hāʻena Beach." Before the trip, the first day: "Fri 10 Jan: 24° / 19°, rain likely 14:00 to 17:00" |
| The arc on the sky card | Fine rain over the hours it is due, so it is seen coming along the day's path. Decoration: the line says the same |
| Day heading | An icon and "27° / 21°", then "Rain 14:00 to 17:00" on a wet day. Quiet text, after the day's title. Not on today while the sky card is above it: the card has just said it |
| An event outdoors that the rain falls on | "Rain likely" under its place, in amber |
| Under a day heading | "Thursday looks drier for Hāʻena Beach." with **Swap with Thursday**, which opens the swap panel (PLAN-12) with that day chosen |
| Something else, while rain is due in the open time | "Rain likely until 17:00, so indoor ideas come first." Those ideas are marked "Indoors", and **Pick for us** chooses among them when there are at least two |
| Ask bar | "Will it rain?", "what's the weather" and the like are answered on the device |

- **Rain is likely** in an hour with a chance of at least 50% and at least 0.2 mm. A chance alone flags drizzle nobody notices. A dry hour between two wet ones does not split them. Snow and thunderstorms are named as such.
- **Hours only for five days ahead.** Beyond that a forecast cannot tell which hour it rains, so the heading says "Rain possible", and no event is marked and no swap offered. Nothing is shown beyond ten days or for a day that is over.
- **Outdoors** means an activity whose title and place don't say otherwise. One word list (museum, gallery, aquarium, theatre, market hall, spa and so on) says what is indoors. Meals, stays, transport and flights are never marked, nor is "Lunch with Mei" added as an ordinary event; a picnic is. When it cannot tell, the app states the rain and the event, and leaves the rest to people.
- **A drier day** is offered only when the swap helps: count the outdoor events the rain would fall on, on both days, before and after the swap (`planSwap`, so booked events and flights stay). It has to go down, and the swap must not make anything overlap or move it to a time its place is listed as closed (PLAN-13). The fewest wins, then the nearest day.
- **Only the waking day counts** for a heading and its icon: rain that falls entirely between midnight and 06:00 is left out. Rain past both ends reads "Rain all day", one that began in the night "Rain until 09:00", one that goes on to midnight "Rain from 18:00", and more than two stretches "Rain on and off 08:00 to 21:00".
- **Each place has its own forecast:** the north shore can be wet while the south is dry, and a lookout at 1,200 m is ten degrees colder than the beach below. So the place is chosen with care. The sun lines can borrow any place on the trip; the weather cannot.
  - *An event:* its own pin, or its day's place when it has none.
  - *The card and Something else:* where people are or are going: what is on, else what is next, else tonight's stay, else the day's place.
  - *A day:* where they sleep that night, else its first pinned event, else where they slept the night before. A day with none of these takes the trip's first pin, but only when all the trip's pins are within 50 km. A trip without any pin takes its destination, but only when that is a city: the middle of a country or an island is somewhere else.
  - Otherwise nothing is said.
- °C, like the kilometres elsewhere.

### Where it comes from

Open-Meteo, which needs no account or key. The server asks, not the browser, and sends only coordinates rounded to two decimals (about 1 km): no names, dates or anything about the trip or the person. One decimal is too coarse: it moves a beach 300 m up the mountain behind it. Places closer than 8 km to one already chosen share its forecast, at most twelve a trip. Answers are kept in memory for an hour, for everyone.

`WEATHER_BASE_URL` points at another Open-Meteo server, or turns weather off with `"off"`. Turned off, the app looks and works exactly as it does without this section.

The licence asks for a link beside the forecast: "Open-Meteo" stands at the end of the card's line, and "Weather data by Open-Meteo.com" at the end of the itinerary while a day shows any.

### When it is not there

- The page never waits for it. The card keeps one line free from the start, so on most days nothing moves when it comes. A warning may take a second line: on the trip page only the first time it is read, on the dashboard whenever it opens.
- It is asked for again every hour while the page is in view, and when the connection comes back after longer than that.
- It is saved with the trip (TRIP-13), so it works without internet. When it is over 3 hours old the card says "Forecast from 08:10", or "Forecast from Wed 08:10" on another day. After 48 hours it is not shown.
- If the service fails, the last forecast stays, and otherwise there is none. No error is shown: nobody can do anything about it.
- Signing out removes it with the saved trips.

## Opening hours (PLAN-13)

Arriving at a closed door is the other common way a day goes wrong, and it can be seen coming. With place lookup set up (`GEOAPIFY_API_KEY`), the app compares the plan with each place's listed hours. Volunteers keep those hours in OpenStreetMap: many places have none, and some are out of date. So the app says what is *listed*, never that a place *is* closed, and says nothing when it does not know.

### What it says

| Where | What |
| --- | --- |
| Event row | Only when the plan and the hours disagree, in amber under the place (wording below) |
| Checks ("2 to check") | "Hanalei Dolphin looks closed at 14:00", and "OpenStreetMap lists 17:00 to 21:00 on Mon 11 Jan. That can be out of date, so check with the place." Opens the event. **Dismiss** silences the row and the sky card too: someone who knows better is not asked again, until the event moves to another day, time or place |
| Sky card | For what is next: "Listed to open at 17:00. Check before you go." While something else is still on, with the name: "Hanalei Dolphin is listed to open at 17:00. Check before you go." |
| Running late, Swap days | Before anything changes: "Kauaʻi Museum is listed to close at 16:00." Running late then offers to skip it. A dismissed check does not silence these: they ask about another time |
| A drier day (TRIP-20) | Never offered when it moves something to a time its place is listed as closed |
| Event view | "Mon 11 Jan: 11:00 to 21:00", then "Listed on OpenStreetMap, can be out of date", which links to the place there. Also when nothing is wrong |

| The event starts | It says |
| --- | --- |
| On a day with no hours | Listed as closed that day |
| Before the first opening | Listed to open at 17:00 |
| Between two openings | Listed as closed 14:00 to 17:00 |
| After the last closing | Listed as closed from 15:00 |
| While open, but it closes 15 minutes or more before the event ends | Listed to close at 16:00 |

- **What is checked:** meals and activities that are still to come, in the plan, with a pin, a place name and a date. Without a time, only a day with no hours counts. The end counts only when someone set a length; the app's own guess does not.
- **Unknown is silence:** no match, no hours, "by appointment", hours by sunrise or sunset, and anything the parser cannot read. "10:00+" has a known opening and an unknown closing.
- **The right place:** within 300 m of the event's pin, with the whole name, by the same rule as automatic pins (MAP-2). "Kimo's" may be "Kimo's Restaurant", unless "Kimo's Barber Shop" is there too. A street address is no name, so it has no hours. A wrong place's hours are worse than none.
- Hours past midnight belong to the day they start on. Before six in the morning, the app says nothing when the day before is unknown: that night may not be over. Public holidays count where the listing mentions them.
- The AI Planner gets the hours of the events that have them, is told they are listed in OpenStreetMap and can be out of date, and says so when it uses them (CHAT-13).

### Where it comes from

Geoapify, which the app already uses for place lookup: one search for the name around the pin, then that place's details. The place name and its pin leave the server, nothing about the trip or the person: not the event's title either, which can name someone. The hours are read on the server with the OpenStreetMap community's own parser (`opening_hours`), so none of it goes to the browser: the page gets plain opening and closing times for the days of the trip and works them out against any day, online or not. On a very long trip that is the next 60 days, and the day of each event after that.

Answers are kept in the database for 30 days, by a fingerprint of the name and the place, with no link to a trip or a person. "Not found" and "no hours" are answers too. Lookups run in the background after an event is added or changed and when an editor opens a trip, at the same pace as automatic pins, and arrive by the usual live update. A lookup that fails is not kept and is tried again another time. Without a key nothing is looked up, and the app is as it was.

## Show card (TRIP-18)

"Show to a driver", in the event's menus and on the sky card. Full screen, very large type: place name, address, and the booking reference if there is one. Black on white in every theme, works offline, closes with Escape or a tap on Close. It keeps the screen awake where the browser allows.

## The trip you took (TRIP-19)

After the trip, the sky card becomes a story on a dusk sky: "You did 14 of 17 things, and found 3 along the way." A past event with no outcome counts as done. "Found along the way" is an event added on or after the first day of the trip. Under it: days, places and distance between mapped stops, and the list of what was skipped, each with **Save as an idea**.

## Without internet (TRIP-13)

Signal drops exactly when plans change: in a canyon, on a plane, on hotel wifi that says it is connected and is not. The live day has to work there. This replaces the old rule that everything is read-only offline.

### What works

| Without internet | Needs a connection |
| --- | --- |
| Read every part of the trip, with booking references, notes, tonight's stay and the last forecast | The AI Planner |
| Running late, Skip, Done, another day, Swap days, shift a time | Sharing, trip details, covers |
| Add an event, "Do this now" from an idea, "What did you do instead?" | Editing other fields of an event, and deleting |
| Tick off Prep, add an expense | Place search and routed travel times |
| The map around your stops, Directions (opens the maps app), Show card, sunrise and sunset | Gmail scan |

A control that needs a connection stays visible, is disabled, and says "Needs a connection". If the signal drops while someone is typing in a field, the text stays and saves when the signal is back.

### Knowing we are offline

`navigator.onLine` only says a network exists, not that it works. One small store (`src/lib/connection.ts`) owns the answer and everything reads it through `useOnline()`:

- Offline as soon as the browser says so, or when a request fails to reach the server or takes too long: 8 s for a save, 5 s for a check. AI replies and uploads have their own limits.
- Online again on the first answer from the server. While offline and in view, the existing revision check keeps asking, with its backoff. There is only one poller.

### Saved ahead

- Trips under way, or starting within 14 days, are saved to the device whenever the app is opened online, without having to open them first. Any trip that is opened is saved too, as today.
- Saved means everything needed: the page, every piece of code it loads later (panels, dialogs, map), its cover, and the map around its stops at zoom 10 to 14, at most 400 tiles a trip. The tiles come from the map service the app already uses. Skip the map when the browser asks to save data.
- Ask the browser to keep the storage (`navigator.storage.persist()`).
- *More* says "Saved on this device, 14:05" or "Saving for offline…".
- Opening a page with a weak signal: if there is a saved copy and the network has not answered in 3 s, show the saved copy and keep loading in the background.
- That limit is only for opening a page. A page that is already open and refreshes itself waits for as long as it takes, and never reloads because of the network: reloading would wipe what someone is typing.
- A slow old answer never replaces a newer saved copy.
- Opening something that was never saved shows a proper page in the app's look, listing the trips that are on this device.

### Changes wait their turn

Every change in the left column above goes through one queue (`src/lib/outbox.ts`, in IndexedDB), online or not. There is one path, so offline is not a special case.

- The page updates at once. If the change cannot be sent, it stays in the queue, survives a reload or closing the app, and the event says "Waiting to send". The saved page is always shown with the waiting changes applied.
- Undo of a change that has not been sent just removes it.
- Back online, changes are sent in order, by one tab only.
- Sending twice is safe. Replan compares values, not versions: a change applies if the start and outcome the person saw are still there, and counts as saved if the event already has what was asked. A new event or expense carries an id made on the device, and the server returns the existing one if it already has it.
- **Someone changed the same thing meanwhile:** nothing is overwritten. The attention line says "1 change needs you", and opens to "Mei moved Hanalei Dolphin to 19:30 while you were offline. You moved it to 20:00." with **Keep 19:30** and **Use 20:00**. The other changes still go through. Edits to different things never conflict.
- **The server fails on one change:** changes to other things go on without it. It is tried again with growing pauses. After five failures the page says so, with **Try again**, **Copy** and **Dismiss**.
- A time limit covers the whole answer, not only its first bytes, so a reply that never finishes cannot hold up the queue.
- **The browser will not store anything** (private windows, a full disk, storage that broke while the page was open): changes are kept in memory and sent the same way, and the page says to keep it open while something is waiting. No change is ever reported as saved before it is stored or sent.
- Signed out by the server: the queue waits, and goes out after the same person signs in. Access removed, or the trip deleted: say plainly that the changes could not be saved, and list them so they can be copied.

### What the person sees

- No banner across the page. A small "Offline" label in the app header. Pressing it says: "Saved on this device at 14:05. You can still move, skip and add events. 3 changes will be sent when you are back online." with **Try again**.
- Back online: one toast, "Back online. 3 changes saved."
- Travel times fall back to estimates and say "about".
- The Ask bar becomes "Search this trip" and still understands the simple things on the device: "running 30 min late", "skip the museum", "what's next". These also work online, without waiting for the AI.

### Privacy

Everything saved is private to the signed-in person on that device. Signing out, deleting the account or signing in as someone else removes saved trips, map tiles and the queue. If changes are still waiting, signing out asks first: "2 changes have not been sent. Sign out anyway?"

## Other pages

One left edge, one right edge: the logo, headings and cards start at the same line on every page, and the avatar ends where the content ends.

**Dashboard**

- While a trip is under way, it comes first, on the phone too: a small sky card with what is on now or next and **Open today**. Before a trip, the same card says "In 21 days". It has no replanning buttons.
- The card sits at the top of the list column, above "Your trips", so it never covers the globe. On the phone the order is: that card, the list, the globe.
- Trip card: photo (or a small sky with the first letter in white: one of the five sky gradients, picked from the trip's id so it stays the same), title, dates as "12–19 Jan", and one status line, the most useful of: "3 bookings overdue", "14 to book", "In 21 days", "Day 2 of 3", "37 days ago". A menu holds the rest (Show on globe, Trip details, and so on). The whole card opens the trip. Gone: the coloured edge, the row of text links, the role when it is "Owner", and the "Upcoming" and "Ongoing" labels, which the dates already say. "Shared by Sam" stays.
- All, Upcoming, Ongoing and Past look like the trip page's tabs: text with small counts.
- Globe: pin labels are plain text on a soft white patch, without an outline. No hint text about dragging and zooming. No line between globe and list.

**New trip**

- It asks for what people know first: **Where to?**, **When?**, then the name, which is filled in from the place ("Kyoto") until someone types their own.
- The time zone comes from the place (`PlaceDTO.timeZones`) and is shown as one line with **Change**. If the place has several, ask which; if it is only typed text, start from the device's zone and say so. Budget and the rest are under **More options**.
- The "Live trip preview" card goes: it repeats the form and pushes it off the screen.
- The text never says "on the right"; on a phone the AI Planner is a tab.

**Bookings, Ideas, Prep**

- A 24px heading in the content column with its controls on the same line, instead of the wide left rail.
- **Ideas** starts with a one-line quick add ("Add an idea, or paste a map link"); **More fields** opens the rest in place. An idea is a row like an event: title, place and price on the left; the star with its count, **Add to a day** and a menu (Edit, Delete) on the right. "Promote" is our word, not theirs: say "Add to a day" everywhere. The same link is never shown twice.
- **Prep** starts with a one-line quick add too; the category is a small menu in that line.
- **Bookings** rows line up like events: title and when it is due on the left, **Mark booked** and a menu on the right. Filters with nothing in them are not shown.
- An empty view says what it is for and gives one button.

**Settings**

- Each theme shows a small picture of itself, drawn with its own tokens by setting `data-theme` on the preview, instead of a grey box with a coloured disc. The chosen one has an ink ring and a check.
- Something that is not available on this server is one quiet line, not a card with a boxed message.

**Fields, everywhere**

White inside with a thin border, radius 12px. A grey fill with a dark outline looks disabled. Labels are 13px, and "(optional)" is the exception that gets marked. Dates use one control with both ends where the page asks for a range.

**Event page on the phone**

One bar: a back button on the left; Previous, Next and the menu on the right, as icons with names. Not two rows of outlined buttons, and no app header above it: like on the trip page, back leads home.

**Adding an event**

The Add form asks in the order people think: what (the title), when (date and time side by side), where, and the type. A stay also asks for the nights, a flight for its flight fields. Everything else is under **More options**: booking, price, duration, notes, no date yet, and a different time zone. It opens by itself when something in it is already filled in or has an error. The event's time is the trip's local time, said in one quiet line with **Change**; the list of time zones is built only when someone asks for it, because building it held the form back by a quarter of a second on a phone.

**Share**

The form comes first. Above it one sentence: "Everyone you invite sees the whole trip, including prices, exact places and booking references." **What they can see and do** opens the full list (ACCESS-8) and the three roles in place. For an invitation by link, the warning that whoever opens it first joins stays visible. The list of people follows.

**Trip details, AI Planner, sign-in, invitations:** no new behaviour. They take the new controls, spacing and type.

## Motion

- One easing, `cubic-bezier(.32,.72,0,1)`: 180ms for small things, 320ms for panels and cards, 480ms for the sky. Paper and Archipelago keep their own easing and slightly different durations ([Themes v1](themes-v1.md#motion)).
- Only `transform` and `opacity`. Nothing loops except the sun's soft glow.
- When times change, rows slide to their new places, so you see the day rearrange.
- The day strip's selection slides between days.
- Buttons press to 97%, or dip into their shadow in Archipelago. Content never waits for an animation.
- Reduced motion turns all of it off.

## Rules that must keep holding

- Unit tests and ESLint guard the design system. Read `tests/unit/css-integrity.test.ts` and `eslint.config.*` first. If a guard blocks something this document asks for, change the guard on purpose and say why. Never work around it.
- Viewer, editor and owner see only what they may do. Print still gives a clean itinerary.
- Focus goes back to whatever opened a panel. Escape closes. Every control works from the keyboard and has a name.
- 44px touch targets, no sideways scrolling at 390px, text contrast at least 4.5:1, field borders at least 3:1.
- The theme changes only the look, never what is shown.
- Outside services get the least that works, from the server: rounded coordinates for the weather, never a name, date or person. Saving the map ahead uses the map service the app already uses.

## Phases

Each phase ends with all checks passing, screenshots of the real app, and one or more small commits.

| Phase | Contents |
| --- | --- |
| A. Foundation | Finish the replan engine and its tests; every reader of events respects done and skipped; tokens, type, shared controls, app header |
| B. Trip page | Title row, tabs, day strip and shapes, attention line, timeline, map column, adding, Ask bar |
| C. Without internet | Connection store, the queue, safe re-sending on the server, saving ahead, weak signal, offline page, map tiles, the Offline label, conflicts, clearing on sign-out |
| D. The live day | Sky card, running late, skip, done, another day, something else, on-device commands, AI context; all of it through the queue |
| E. Everything else | Dashboard, Bookings, Ideas, Prep, New trip, Settings, panels, dialogs, AI Planner |
| F. Extras and finish | Swap days, show card, trip story, sun lines, motion, all themes, phone, accessibility, PRD and design docs |

### The offline check

Run on a production build, because the service worker is not used in development. Phase C passes when all of this holds, and phase F runs it again:

1. Open only the dashboard online, then go offline and open the current trip: the full page, with streets on the map.
2. Offline, move, skip, add and tick things off; reload. Every change is still there and marked as waiting.
3. Meanwhile another member renames one of those events and moves another. Go back online: the rename does not conflict, the move asks, everything else is saved once. Check the database rows.
4. The server saves a change but its answer is lost: no duplicate, no false conflict.
5. The network hangs instead of failing: the trip opens from the saved copy within 4 s, and a change is marked as waiting within 9 s.
6. Sign out: no saved page, map tile or queued change is left on the device.
7. Every answer takes 4.5 s while someone fills in a new event and another member changes the trip: the page does not reload and the text is still there.
8. An answer starts and never finishes: the change is sent again and saved once, and the next one goes out within 15 s of the network returning.
9. The server answers every replan with 500: an idea added afterwards is saved, and the page says which change is stuck.
10. The browser refuses storage: a change made online is saved, and one made offline is saved when the network returns.
