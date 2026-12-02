---
name: navigation
description: Make in-app navigation instant and calm — a click paints the destination's own loading state at once, one loading step at most, nothing moves after the first paint, reads start on intent and page code is loaded ahead, with a short settle-in transition; measured frame by frame. Use when a click shows two loading screens, a plain or wrong frame before the page, a skeleton on every revisit, content that jumps after load, a full reload inside the app, when adding routes, links, loading boundaries or lazy pages, or when asked for smoother or "instant" navigation.
---

# Navigation

One rule: **after a click the next painted frame is the destination's own frame, and every
frame after it only fills values in.** The old page, then the destination's loading state, then
the destination: no other frame, no second skeleton, nothing that moves.

[skeleton](../skeleton/SKILL.md) decides what a loading state looks like; this skill decides
how many of them a navigation shows and when its code and data arrive.

## Hard rules

| # | Rule | Broken when (observed) |
| --- | --- | --- |
| N1 | **One loading step per navigation.** Between the click and the settled page the screen shows at most the destination's own loading state; never a generic frame, another page's skeleton, a blank content area, or a second skeleton after the first. | A plain grey frame showed while the page's code downloaded, then the page's own skeleton while its data loaded: two steps on every click. |
| N2 | **A loading boundary wraps only the pages it was drawn for.** A boundary or route-level fallback on a parent wraps every child below it; a page-specific placeholder there flashes on every child's first load. Scope it to its page (a route group, or move it down). | A workspace chooser's loading screen sat on `/workspace` and flashed before every workspace page on a hard load. |
| N3 | **The destination's code is in before the click.** Code-split pages are fetched once the browser is idle (and on intent); once fetched, the lazy wrapper renders in the same frame, with no Suspense turn. The page a selection lands on most is not split from its loading state. | A lazy page's fallback (a generic frame) showed for ~300 ms on every first visit although its data was already cached. |
| N4 | **Reads start on intent, not on click.** Pointer resting on a link (~80 ms dwell, so sweeping a table does not read every row) or focus reaching it starts exactly the reads the destination makes on the server, through the same prefetch functions; fresh cached reads are not repeated; reads asked together travel as one batch where the API batches. | List pages, case pages and tabs showed their skeleton for one round trip after every click. |
| N5 | **A revisit renders from cache.** When the destination's data is cached the click shows the page, not its skeleton. A remount (placeholder handing over to the server's answer) never redraws imperative content from scratch: keep the drawn output keyed by its input and paint a copy synchronously. | A document preview drawn by a library emptied and redrew on every handover. |
| N6 | **Nothing moves after the first paint (CLS 0 on every flow).** Every box that waits for something has its final size from the first frame. | Sidebar footer grew when the session arrived; a logo pushed a form down twice; a cover title dropped when its logo loaded; a preview pane collapsed and grew back; a late serif font reflowed right-aligned text. |
| N7 | **No full reload inside the app.** Switchers and menus navigate through the router, with their targets prefetched when the menu opens; `window.location` only to leave the app. | A workspace switcher used `location.assign`: every switch repainted the whole app from a blank page. |
| N8 | **Motion is a settle-in, not a crossfade.** Only a page change animates (keyed by path, not query); the old page leaves at once (two pages of text crossfading read as a smear), the new one rises in ≤ 150 ms, persistent chrome does not move, clicks pass through the transition, reduced motion turns it off. Click → first frame stays ≤ 100 ms. | A 90 ms crossfade overlapped two pages' text mid-transition. |
| N9 | **Measured, not assumed.** Claims about frames come from painted frames of a production build under production-like latency, every flow before and after (section "Measure"). | DOM states that never reached the screen looked like redundant frames; a local server hid a frame a real network showed. |

## N6 in detail: reserve every box

- Session- or permission-dependent chrome (account row, switcher, owner-only control) renders
  its real row with a bar in the value's place, never `null` and then the row.
- An image of unknown size holds its maximum box until it has loaded. `onLoad` can fire before
  hydration attaches it: also check `img.complete` in a ref callback.
- A pane drawn asynchronously (document previews, charts, editors) keeps its placeholder until
  the first draw lands, then swaps in place.
- A select shows its chosen option's text in the server HTML. Headless selects often render the
  value only after their list mounts; pass the selected label as the value's children.
- Images in a page a navigation opens are `loading="lazy"` or have an `onLoad`: React holds a
  navigation's commit until other images load, and a new boundary shows its fallback meanwhile
  (observed: a cached report showed its whole-page skeleton on every other revisit).
- A font that sets text above the fold on any page is preloaded; a late font reflows text, and
  right- or centre-aligned text moves sideways.
- A fixed-size container is not enough when its contents' height depends on a read: reserve the
  height the loaded content has at that width (min-height from the placeholder, not the minimum).

## N3 and N4: the shapes

- **Preload code:** one helper wraps a dynamic import, exposes `preload()`, and renders the
  loaded component directly once it is in; only a first use before then suspends into the
  page's own fallback. Call every page's `preload()` from the shared shell once the browser is
  idle (`requestIdleCallback`, `setTimeout` fallback). The cost is downloading pages the user
  may not open: say so in the PR, and keep public pages out of it ([page-load](../page-load/SKILL.md)).
- **Prefetch on intent:** one delegated listener on the shell (`pointerover` with a dwell timer,
  `pointerout` clears it, `focus` immediately) reads the link's URL and maps it to the route's
  own prefetch function, one table from path pattern to reads. Links need no per-link wiring and
  new routes add one table row. Never prefetch for links outside the app's origin.
- Data from intent prefetch lands in the same cache the page reads, under the same keys, so the
  page's placeholder renders it at once (N5).

## Measure

`scripts/measure.mjs` in this skill drives a headless Chromium (Playwright) through every flow.
On each animation frame it records the page's signature (path, visible skeleton bars, inert
placeholders, visible heading, content length, whether the persistent shell is visible), marks
each change in the Chrome trace, and counts the trace screenshots taken while each state was
current: a state with no screenshot never reached the screen. It also records every layout
shift with the element that moved and saves a screenshot per state.

Measuring drives a browser, so the project's browser rules apply. Attach to the browser that
is already running with `--cdp http://127.0.0.1:9222` (Chrome started with
`--remote-debugging-port=9222`): the script opens one tab in its current window, sets that tab's
viewport, and closes it afterwards. Without `--cdp` it launches a separate headless Chromium,
which those rules allow only when the user asked for an isolated run.

1. Build for production and start it. Put the API behind the production hop's delay:
   `node .agents/skills/navigation/scripts/measure.mjs proxy --target <api-port> --port <p> --delay 80`
   and point the server's API URL at `<p>`.
2. Write a flows file (keep it out of the repo, or under an ignored folder):

   ```json
   {
     "base": "http://localhost:3000",
     "login": { "path": "/api/auth/dev-login" },
     "bars": "[class*=animate-skeleton]",
     "shell": "aside",
     "loads": [{ "name": "load:list", "url": "/w/1" }],
     "navs": [
       {
         "start": "/w/1",
         "steps": [
           { "name": "nav:list->item", "click": "main tbody a[href='/w/1/items/7']" },
           { "name": "nav:item->back", "history": "back" }
         ]
       }
     ]
   }
   ```

   `bars` selects a visible placeholder bar, `shell` the chrome every page keeps. Use
   `storageState` instead of `login` for apps without a local test login (a launched browser
   only; an attached one already has the user's session). Cover every route as a
   full load, and every link type (sidebar, list row, tab, breadcrumb, back link, browser back
   and forward, a revisit) as a navigation.
3. `measure.mjs measure flows.json temp/nav/before --latency 60` on the base commit (a
   throwaway worktree), the same on the change into `temp/nav/after`, then
   `measure.mjs compare temp/nav/before/results.json temp/nav/after/results.json`.

Per flow `compare` prints: ms to the first painted frame, painted skeleton states and their time
on screen, painted frames without the settled page's shell, and the cumulative layout shift.
Times run from the click in wall-clock time, so a click that reloads the whole document counts
the wait for the new one. Read the per-state log for the cause: `P` marks a painted state,
`SHIFT` names the element; a shift within 500 ms of the click is listed too, marked as left out
of CLS (as the metric does), because a page that jumps right after a click still breaks N6.

| Symptom in the log | Cause | Rule |
| --- | --- | --- |
| A painted state without the shell, or with another page's heading | A parent's loading boundary | N2 |
| A plain frame before the page's own loading state | Page code fetched at the click | N3 |
| Skeleton for about one round trip after the click | Reads started at the click | N4 |
| Skeleton on a revisit, or a pane emptying and refilling | Cache bypassed or imperative redraw | N5 |
| Any `SHIFT` | An unreserved box | N6 |
| First painted frame > 100 ms | A blocking transition or a full reload | N7, N8 |
{{#if NEXTJS}}

## In Next.js

- `loading.tsx` is a boundary for its segment **and every segment below it** (N2). A loading
  state meant for one page lives in a route group with that page: `app/(entry)/page.tsx` and
  `app/(entry)/loading.tsx`.
- A `<Link>` prefetches the route up to its nearest loading boundary, including that
  boundary's client code: the loading state is what makes the click paint at once. Keep full
  `prefetch={true}` off dynamic routes ([page-load](../page-load/SKILL.md#6-prefetch)); data
  arrives through N4 instead.
- A route-level loading state that renders the destination page in its own pending state (chosen
  by path, controls `inert`) serves both the first load and navigation; its page views are the
  N3 preloadables. `next/dynamic` cannot be preloaded: use the helper above.
- Code-split views still suspend on the first server render of each route on a cold instance,
  so a hard load there can paint the fallback for one frame. Make that fallback the closest
  generic frame, never another page.
- Page transitions use React's `<ViewTransition>` (from `react`): wrap the layout's
  `{children}` in a client component keyed by `usePathname()` with `enter="page-in"` and
  `default="none"`; hide the old root snapshot and give the new page a short rise:

  ```css
  ::view-transition { pointer-events: none; }
  ::view-transition-old(root) { display: none; }
  ::view-transition-new(root) { animation: none; }
  ::view-transition-new(.page-in) { animation: 140ms ease-out both page-settle; }
  @keyframes page-settle { from { opacity: 0.3; translate: 0 3px; } }
  @media (prefers-reduced-motion: reduce) {
    ::view-transition-new(.page-in) { animation: none; }
  }
  ```

  Keying remounts everything under that layout on a path change: put it where no nested layout
  below holds state, and do not wrap the element a CSS `:has()` rule targets as a direct child.
- Switchers call `router.prefetch()` for each target when they open, then `router.push()` (N7).
{{/if}}

## Done when

- Every flow, after: at most one painted loading state; no painted frame without the settled
  page's shell; CLS 0; first painted frame ≤ 100 ms; a revisit paints no skeleton.
- Skeleton time left after a hovered click is the destination's own work (a render, a heavy
  read), named in the PR.
- The before/after `compare` table is in the PR description, with the run's latency settings.
- Trade-offs (code preloaded at idle, a slower first frame from the transition) are stated.
