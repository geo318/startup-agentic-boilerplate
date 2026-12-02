#!/usr/bin/env node
// Navigation frames: what the app paints between a click (or a page load) and the settled page.
// For every flow it records each distinct visual state, whether the browser painted it, every
// layout shift with the element that moved, and a screenshot of each state.
//
//   node .agents/skills/navigation/scripts/measure.mjs measure <flows.json> <out-dir> [--latency <ms>] [--only <text>]
//   node .agents/skills/navigation/scripts/measure.mjs compare <before>/results.json <after>/results.json
//   node .agents/skills/navigation/scripts/measure.mjs proxy --target <port> [--port <port>] [--delay <ms>]
//
// Needs `playwright` (a dev dependency; `npx playwright install chromium` once). Run against a
// production build: development servers compile on first visit and do not prefetch, so their
// frames are not what users see. Flows file: see the skill's "Measure" section.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright";

// A state counts as settled once nothing changed and no skeleton bar showed for this long.
const SETTLE_MS = 1500;
const SETTLE_LIMIT_MS = 20_000;
// Time for the viewport's link prefetches to finish before the next click.
const IDLE_MS = 2500;
// How long the pointer rests on a link before clicking, as a person does.
const HOVER_MS = 150;

// Runs in the page: records a state on every animation frame in which the page's signature
// changed, plus layout shifts and the moment of the click.
function recorder({ bars, shell }) {
  const rec = { states: [], shifts: [], clickAt: null, n: 0 };
  window.__rec = rec;

  const describe = (node) => {
    if (node?.nodeType !== 1) {
      return node ? node.nodeName : "?";
    }
    const cls = (node.getAttribute("class") ?? "").split(/\s+/).slice(0, 4).join(".");

    return `${node.tagName.toLowerCase()}${cls ? `.${cls}` : ""} "${(node.textContent ?? "").trim().slice(0, 30)}"`;
  };
  const rect = (r) => `y${Math.round(r.y)} h${Math.round(r.height)}`;

  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      rec.shifts.push({
        t: entry.startTime,
        value: entry.value,
        input: entry.hadRecentInput,
        sources: entry.sources.map(
          (s) => `${describe(s.node)} ${rect(s.previousRect)} -> ${rect(s.currentRect)}`,
        ),
      });
    }
  }).observe({ type: "layout-shift", buffered: true });

  addEventListener(
    "pointerdown",
    () => {
      rec.clickAt = performance.now();
    },
    true,
  );

  const visible = (el) => el.checkVisibility();
  const signature = () => ({
    path: location.pathname + location.search,
    bars: [...document.querySelectorAll(bars)].filter(visible).length,
    inert: document.querySelectorAll("[inert]").length,
    h1: ([...document.querySelectorAll("h1")].find(visible)?.textContent ?? "").trim().slice(0, 40),
    text: (document.querySelector("main") ?? document.body).textContent.length,
    shell: [...document.querySelectorAll(shell)].some(visible),
  });

  let last = "";
  const tick = () => {
    const state = signature();
    const key = JSON.stringify(state);

    if (key !== last) {
      last = key;
      rec.n += 1;
      performance.mark(`state:${rec.n}`);
      rec.states.push({ t: performance.now(), n: rec.n, ...state });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function option(args, name, fallback) {
  const at = args.indexOf(name);

  return at === -1 ? fallback : args[at + 1];
}

class Session {
  constructor(page, cdp, out) {
    this.page = page;
    this.cdp = cdp;
    this.out = out;
    this.frames = [];
    this.results = [];
    cdp.on("Page.screencastFrame", async (frame) => {
      this.frames.push({ ts: frame.metadata.timestamp * 1000, data: frame.data });
      await cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
    });
  }

  async settle() {
    const start = Date.now();

    while (Date.now() - start < SETTLE_LIMIT_MS) {
      const quiet = await this.page.evaluate((ms) => {
        const last = window.__rec?.states.at(-1);

        return Boolean(last) && performance.now() - last.t > ms && last.bars === 0;
      }, SETTLE_MS);

      if (quiet) {
        return true;
      }
      await this.page.waitForTimeout(100);
    }

    return false;
  }

  async measure(name, act, { load = false } = {}) {
    const { page, cdp } = this;

    if (!load) {
      await page.evaluate(() => {
        const rec = window.__rec;
        rec.states = rec.states.slice(-1);
        rec.shifts = [];
        rec.clickAt = null;
      });
    }
    this.frames = [];
    await page
      .context()
      .browser()
      .startTracing(page, {
        screenshots: true,
        categories: ["disabled-by-default-devtools.screenshot", "blink.user_timing"],
      });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, everyNthFrame: 1 });
    await act();

    if (!load) {
      // The first state after the click; a navigation that changed nothing times out here.
      await page
        .waitForFunction(
          () => {
            const rec = window.__rec;

            return rec.states.some((s) => s.t > (rec.clickAt ?? rec.states[0].t));
          },
          null,
          { timeout: 5000 },
        )
        .catch(() => {});
    }
    const settled = await this.settle();
    const trace = JSON.parse(String(await page.context().browser().stopTracing()));
    await cdp.send("Page.stopScreencast");
    const rec = await page.evaluate(() => ({
      ...window.__rec,
      timeOrigin: performance.timeOrigin,
    }));
    const origin = load ? 0 : (rec.clickAt ?? rec.states[0].t);
    const states = rec.states.map((s, i, all) => ({
      ...s,
      at: Math.round(s.t - origin),
      for: i + 1 < all.length ? Math.round(all[i + 1].t - s.t) : null,
    }));
    const painted = paintedStates(trace.traceEvents ?? trace, states);

    for (const state of states) {
      state.painted = painted.get(state.n) ?? 0;
    }
    const shifts = rec.shifts
      .filter((s) => !s.input && s.t >= origin)
      .map((s) => ({ ...s, at: Math.round(s.t - origin) }));
    const result = {
      name,
      settled,
      cls: Number(shifts.reduce((sum, s) => sum + s.value, 0).toFixed(4)),
      states,
      shifts,
    };

    this.saveFrames(name, states, rec.timeOrigin + origin);
    this.results.push(result);
    printResult(result);
  }

  saveFrames(name, states, originWall) {
    const dir = path.join(this.out, name.replace(/[^a-z0-9-]+/gi, "_"));
    fs.mkdirSync(dir, { recursive: true });
    const frames = this.frames.map((f) => ({ at: Math.round(f.ts - originWall), data: f.data }));

    for (const state of states) {
      const frame = frames.find((f) => f.at >= state.at) ?? frames.at(-1);

      if (frame) {
        const file = `${String(Math.max(0, state.at)).padStart(5, "0")}ms_state${state.n}.jpg`;
        fs.writeFileSync(path.join(dir, file), Buffer.from(frame.data, "base64"));
      }
    }
  }
}

/** How many frames the browser painted while each state was current (0: never on screen). */
function paintedStates(events, states) {
  const marks = new Map();

  for (const e of events) {
    if (e.name?.startsWith("state:") && !marks.has(e.name)) {
      marks.set(e.name, e.ts);
    }
  }
  const shots = events.filter((e) => e.name === "Screenshot").map((e) => e.ts);
  const painted = new Map();

  states.forEach((state, i) => {
    const from = marks.get(`state:${state.n}`);
    const next = states[i + 1];
    const to = next ? marks.get(`state:${next.n}`) : Number.POSITIVE_INFINITY;

    if (from !== undefined) {
      painted.set(state.n, shots.filter((ts) => ts >= from && ts < (to ?? from)).length);
    }
  });

  return painted;
}

function printResult(r) {
  console.log(`\n=== ${r.name}  settled=${r.settled}  CLS=${r.cls}`);
  for (const s of r.states) {
    const shown = s.painted ? "P" : " ";
    console.log(
      `  +${String(s.at).padStart(5)}ms ${String(s.for ?? "-").padStart(5)}ms ${shown} bars=${s.bars} inert=${s.inert} shell=${Number(s.shell)} h1="${s.h1}" ${s.path}`,
    );
  }
  for (const s of r.shifts) {
    console.log(`  SHIFT +${s.at}ms ${s.value.toFixed(4)} ${s.sources.join(" | ")}`);
  }
}

async function measureAll(flowsFile, out, latency, only) {
  const config = JSON.parse(fs.readFileSync(flowsFile, "utf8"));
  const base = config.base ?? "http://localhost:3000";
  const selectors = { bars: config.bars ?? "[aria-busy=true]", shell: config.shell ?? "nav" };
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    storageState: config.storageState,
  });

  if (config.login) {
    // A local test login, e.g. { "path": "/api/auth/dev-login", "data": {} }.
    await context.request.post(base + config.login.path, {
      headers: { Origin: base, "content-type": "application/json" },
      data: config.login.data ?? {},
    });
  }
  await context.addInitScript(recorder, selectors);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  page.on("console", (m) => {
    if (m.type() === "error") {
      console.log(`CONSOLE error: ${m.text().slice(0, 300)}`);
    }
  });
  page.on("pageerror", (e) => console.log(`PAGEERROR: ${String(e).slice(0, 300)}`));

  if (latency > 0) {
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  }
  const session = new Session(page, cdp, out);
  const wanted = (name) => !only || name.includes(only);

  for (const { name, url } of (config.loads ?? []).filter((load) => wanted(load.name))) {
    await session.measure(name, () => page.goto(base + url, { waitUntil: "commit" }), {
      load: true,
    });
  }
  // A group's start page is opened only when one of its steps is wanted.
  for (const group of (config.navs ?? []).filter((g) => g.steps.some((s) => wanted(s.name)))) {
    await page.goto(base + group.start);
    await session.settle();
    await page.waitForTimeout(IDLE_MS);

    for (const step of group.steps) {
      if (wanted(step.name)) {
        await session.measure(step.name, () => navigate(page, step));
        await page.waitForTimeout(IDLE_MS);
      } else {
        await navigate(page, step);
        await session.settle();
      }
    }
  }
  fs.writeFileSync(path.join(out, "results.json"), JSON.stringify(session.results, null, 2));
  await browser.close();
}

/** A step: `{ "click": "<selector>" }`, hovered first, or `{ "history": "back" | "forward" }`. */
async function navigate(page, step) {
  if (step.history) {
    await page.evaluate(() => {
      window.__rec.clickAt = performance.now();
    });
    await (step.history === "back"
      ? page.goBack({ waitUntil: "commit" })
      : page.goForward({ waitUntil: "commit" }));

    return;
  }
  const link = page.locator(step.click).first();
  await link.hover();
  await page.waitForTimeout(HOVER_MS);
  await link.click();
}

/** Forwards every request to the API after a fixed delay: a stand-in for production's slower hop. */
function proxy(args) {
  const delay = Number(option(args, "--delay", "80"));
  const port = Number(option(args, "--port", "8001"));
  const target = Number(option(args, "--target", "8000"));

  http
    .createServer((request, response) => {
      setTimeout(() => {
        const upstream = http.request(
          { host: "127.0.0.1", port: target, path: request.url, method: request.method, headers: request.headers },
          (answer) => {
            response.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(response);
          },
        );
        upstream.on("error", () => {
          response.writeHead(502);
          response.end();
        });
        request.pipe(upstream);
      }, delay);
    })
    .listen(port, () => console.log(`API on ${target} behind ${delay} ms, at ${port}`));
}

/** First painted frame, skeleton frames on screen and their time, and layout shift. */
function summary(result) {
  const last = result.states.at(-1);
  const painted = result.states.filter(
    (s) => s.painted && (result.name.startsWith("load") || s.at >= 0),
  );
  const skeletons = painted.filter((s) => s.bars > 0);
  const offPage = painted.filter((s) => s !== last && s.shell !== last.shell);

  return {
    first: painted[0]?.at ?? "-",
    skeletons: skeletons.length,
    skeletonMs: skeletons.reduce((sum, s) => sum + (s.for ?? 0), 0),
    offPage: offPage.length,
    cls: result.cls,
  };
}

function compare(beforeFile, afterFile) {
  const read = (file) => new Map(JSON.parse(fs.readFileSync(file, "utf8")).map((r) => [r.name, r]));
  const before = read(beforeFile);
  const after = read(afterFile);
  const cells = (s) =>
    `${String(s.first).padStart(6)} ${String(s.skeletons).padStart(5)} ${String(s.skeletonMs).padStart(6)} ${String(s.offPage).padStart(5)} ${String(s.cls).padStart(7)}`;
  const head = `${"first".padStart(6)} ${"skel".padStart(5)} ${"skelms".padStart(6)} ${"other".padStart(5)} ${"CLS".padStart(7)}`;

  console.log(`${"flow".padEnd(32)} | ${head} | ${head}`);
  for (const [name, result] of before) {
    const next = after.get(name);

    if (next) {
      console.log(`${name.padEnd(32)} | ${cells(summary(result))} | ${cells(summary(next))}`);
    }
  }
  console.log(
    "\nfirst: ms to the first painted frame · skel: painted states with skeleton bars · skelms: their time on screen · other: painted frames without the settled page's shell (another page's frame) · CLS: layout shift",
  );
}

const [command, ...args] = process.argv.slice(2);

if (command === "measure" && args[1]) {
  await measureAll(args[0], args[1], Number(option(args, "--latency", "0")), option(args, "--only"));
} else if (command === "compare" && args[1]) {
  compare(args[0], args[1]);
} else if (command === "proxy") {
  proxy(args);
} else {
  console.error(
    "usage: measure.mjs measure <flows.json> <out-dir> [--latency <ms>] [--only <text>]\n" +
      "       measure.mjs compare <before.json> <after.json>\n" +
      "       measure.mjs proxy --target <port> [--port <port>] [--delay <ms>]",
  )
  process.exitCode = 1;
}
