// The part of verify-flow.js that runs inside Playwright. It is loaded with
// NODE_OPTIONS=--import, so the project's config, tests and app stay exactly as they are:
//
//   - in each worker it wraps browser launch and puts one route under every context a test
//     opens, first to note what the app was asked, then to break the one request that matters;
//   - in the main process, the default export is the reporter that brings the evidence back.
//
// A route registered by the test itself always wins over this one, which is what tells a mocked
// request from one the app really handled. Only a mocked refusal is taken out of the way, to see
// whether the test notices that the refusal is gone.

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { relative } from "node:path";
import { doubledReply, isNamed, isRedirect, isTestHost, marksOf, nameRequest, PATIENCE, sentBy, showsFigure, TELEMETRY, unsavedReply, withoutPart, wrongReply } from "./flow-rules.js";

const NOTE = "verify-flow";
const settings = JSON.parse(process.env.VERIFY_FLOW ?? "null");

/** One id per test, the same in every run and repeat. Playwright's own id changes per repeat. */
const idOf = (project, titlePath) => JSON.stringify([project, ...titlePath]);

/** `api.shop.com` and `www.shop.com` are one app; an analytics host is not. */
const siteOf = (url) => {
  const { hostname } = new URL(url);
  // ponytail: last two labels, so two .co.uk companies look alike. Use the public suffix list if that bites.
  return /^(localhost|127\.|\[::1\])/.test(hostname) ? "localhost" : hostname.split(".").slice(-2).join(".");
};

/** A made-up reply. A page may only read one from another address when it says so. */
const madeUp = (request, status, body) => {
  const { origin } = request.headers();
  const headers = { "content-type": "application/json", ...(origin && { "access-control-allow-origin": origin, "access-control-allow-credentials": "true" }) };
  return request.resourceType() === "document" ? { status, contentType: "text/html", body: `<h1>${status}</h1>` } : { status, headers, body };
};

/**
 * Sends a save on the way the browser would have. Playwright leaves out the headers that say
 * where a request comes from, and an app may refuse a save without them.
 */
async function resend(route, entry) {
  const request = route.request();
  const page = request.resourceType() === "document";
  const site = entry.foreign ? "cross-site" : request.headers().origin === new URL(request.url()).origin ? "same-origin" : "same-site";
  const headers = { ...request.headers(), "sec-fetch-site": site, "sec-fetch-mode": page ? "navigate" : "cors", "sec-fetch-dest": page ? "document" : "empty" };
  let response = await route.fetch({ headers, maxRedirects: 0, timeout: 0 });
  // A 307 or 308 has the save sent again, elsewhere, and the reply that counts comes from there. One hop at a
  // time, because any of them may lead to an address nobody vouched for.
  let url = request.url();
  for (let hops = 0; hops < 20 && [307, 308].includes(response.status()); hops += 1) {
    const next = new URL(response.headers().location ?? "", url);
    if (!isTestHost(next.href, settings.hosts)) {
      entry.refused = next.hostname;
      await route.abort();
      return null;
    }
    if (next.origin !== new URL(url).origin) delete headers.authorization; // as a browser does
    url = next.href;
    response = await route.fetch({ url, headers, maxRedirects: 0, timeout: 0 });
  }
  const { location } = response.headers();
  if (location && url !== request.url()) entry.location = new URL(location, url).href; // the page would look for it in the wrong place
  return response;
}

/** Hands a reply that `resend` brought back to the page. */
const passOn = (route, entry, response) =>
  route.fulfill({ response, ...(entry.location && { headers: { ...response.headers(), location: entry.location } }) });

function watchBrowsers({ test, chromium, firefox, webkit, request: api }) {
  const plan = settings.plan ? JSON.parse(readFileSync(settings.plan, "utf8")) : null;
  /** @type {Map<string, any>} */
  const notes = new Map();
  const pending = new Set();
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

  /** Work a page may not close on, and whose failure is never the test's problem. */
  function hold(work) {
    const safe = work.catch(() => {});
    pending.add(safe);
    return safe.finally(() => pending.delete(safe));
  }
  const quietly = (listener) => (event) => void hold((async () => listener(event))());

  /** Evidence for the running test, carried to the reporter as an annotation. */
  function noteFor(info) {
    const key = `${info.testId}/${info.retry}`;
    if (!notes.has(key)) {
      const note = { started: Date.now(), limited: null, requests: [], entries: new WeakMap(), moves: [], marks: [], part: "", figures: null, shown: false, broke: false, turnedAway: false, doubt: "", blocked: "" };
      info.annotations.push({
        type: NOTE,
        // Playwright reads this once, when the test is over.
        get description() {
          return JSON.stringify({ ...note, entries: undefined });
        },
      });
      notes.set(key, note);
    }
    return notes.get(key);
  }

  /** @returns {{ note: any, entry: any, info: any } | null} null outside a test, or for a request that is not app data */
  function track(request) {
    let info;
    try {
      info = test.info();
    } catch {
      return null;
    }
    if (request.redirectedFrom()) {
      // Playwright never routes these, and the first hop was counted. A save the browser itself took to an address
      // nobody vouched for cannot be stopped any more, but it can be the last.
      if (!/^(GET|HEAD|OPTIONS)$/.test(request.method()) && !isTestHost(request.url(), settings.hosts)) noteFor(info).blocked = new URL(request.url()).hostname;
      return null;
    }
    const raw = request.postDataBuffer();
    const body = raw !== null && raw.length < 1_000_000 ? raw.toString() : null; // anything bigger is a file
    const name = nameRequest({ method: request.method(), url: request.url(), type: request.resourceType(), body });
    if (name === null) return null;
    const note = noteFor(info);
    let entry = note.entries.get(request);
    if (!entry) {
      let foreign = false;
      try {
        foreign = siteOf(request.url()) !== siteOf(request.frame().page().url());
      } catch {
        // No page yet, which only happens for the app's own navigations.
      }
      const { pathname, search } = new URL(request.url());
      const nth = note.requests.filter((r) => r.key === name.key).length;
      entry = { ...name, nth, foreign, path: pathname + search, body, at: Date.now(), move: note.moves.length, handledBy: "mock", status: null };
      note.entries.set(request, entry);
      note.requests.push(entry);
    }
    return { note, entry, info };
  }

  const plannedFor = (info) => plan?.[idOf(info.project.name, info.titlePath)]?.[info.repeatEachIndex];

  /**
   * The fault to apply to this request. From that one onwards, or an app that retries would recover.
   * A read counts from the moment the test got to that page: how often a page polls differs per run.
   */
  function faultFor({ entry, info }) {
    const fault = plannedFor(info);
    if (!fault || !isNamed(entry, fault.key)) return null;
    return (fault.read ? entry.move >= fault.move : entry.nth >= fault.nth) ? fault : null;
  }

  /** Is this the run in which a refusal is turned into a success? */
  function accepting() {
    try {
      return plannedFor(test.info())?.kind === "accept";
    } catch {
      return false; // outside a test
    }
  }

  /** Does to one request what the plan says, and notes whether that really worked. */
  async function breakIt(route, fault, { note, entry, info }) {
    const request = route.request();
    if (note.limited === null) {
      // Whatever made this run slow before now, it gets its extra time from here.
      const limit = Math.max(fault.limit, Date.now() - note.started + PATIENCE);
      note.limited = info.timeout === 0 || limit < info.timeout;
      if (note.limited) info.setTimeout(limit);
    }
    const pretend = async () => {
      await route.fulfill(unsavedReply(fault.runs, sentBy(note.requests, entry)));
      note.broke = true;
    };
    switch (fault.kind) {
      case "fail":
        await route.fulfill(madeUp(request, 500, '{"error":"verify-flow made this request fail"}'));
        note.broke = true;
        return;
      case "lose":
        return pretend();
      case "accept":
        if (fault.runs.length >= 2) return pretend();
        // Never the real thing: a refusal is often mocked so that nobody gets charged.
        await route.fulfill(madeUp(request, 200, "{}"));
        note.broke = true;
        note.doubt = `No other test showed what ${entry.key} answers when it succeeds, so an empty reply had to do.`;
        return;
      case "twice": {
        const first = await resend(route, entry);
        const second = first && (await resend(route, entry));
        if (!second) return void (note.blocked = entry.refused);
        const same = (await first.text()) === (await second.text());
        const marks = marksOf(fault.runs, await first.text(), sentBy(note.requests, entry));
        // An order number the app hands out only once, given twice, means that it knew the second copy.
        if (second.status() >= 400 || (same && marks.length > 0)) {
          note.turnedAway = true;
          note.marks = marks; // so there is one record, which later lists will show twice
          return passOn(route, entry, first);
        }
        note.broke = true;
        if (same) note.doubt = `The app gave the same answer to both copies of ${entry.key}, so it may have recognised the second one.`;
        return passOn(route, entry, second);
      }
      case "partial":
      case "misstated": {
        // Really saved, and the page is told so. What is missing only shows where the record is fetched later.
        const response = await resend(route, entry);
        if (!response) return void (note.blocked = entry.refused);
        note.marks.push(...marksOf(fault.runs, await response.text(), sentBy(note.requests, entry)));
        note.part = fault.part;
        if (fault.kind === "misstated") note.figures ??= { wrong: [], skipped: [] };
        return passOn(route, entry, response);
      }
      case "wrong":
        return rewrite(route, note, wrongReply);
    }
  }

  /** Lets the app answer a read, and gives the page something else. @param {(reply: string) => string | null} change */
  async function rewrite(route, note, change) {
    const response = await route.fetch({ timeout: 0 });
    const body = response.ok() ? change(await response.text()) : null;
    if (body === null) return route.fulfill({ response });
    const headers = Object.fromEntries(Object.entries(response.headers()).filter(([name]) => !/^content-(length|encoding)$/.test(name)));
    await route.fulfill({ status: response.status(), headers, body });
    note.broke = true;
  }

  /**
   * The test's own handlers come first, so a mocked refusal has to be lifted before it gets there.
   * @param {any} target a page or a context
   */
  function liftMocks(target) {
    const { route: register } = target;
    target.route = function (url, handler, options) {
      const lifted = (request) => {
        const tracked = track(request);
        return tracked !== null && faultFor(tracked) !== null;
      };
      return register.call(this, url, (route, request) => (lifted(request) ? route.fallback() : handler(route, request)), options);
    };
  }

  /** @param {any} route @param {{ engine: string, offline: boolean, entered: boolean }} browsing */
  async function handle(route, browsing) {
    const { engine, offline } = browsing;
    const request = route.request();
    const tracked = track(request);
    const fault = tracked && faultFor(tracked);
    if (fault) return breakIt(route, fault, tracked);
    // Nothing is opened, and nothing is written, at an address nobody vouched for. An app that runs
    // here may well save elsewhere.
    const writes = !/^(GET|HEAD|OPTIONS)$/.test(request.method());
    const opens = !browsing.entered && request.isNavigationRequest();
    if ((writes || opens) && !isTestHost(request.url(), settings.hosts)) {
      if (!TELEMETRY.test(request.url())) noteFor(test.info()).blocked = new URL(request.url()).hostname;
      return route.abort();
    }
    if (opens) browsing.entered = true;
    if (tracked === null) return route.fallback();
    const { entry } = tracked;
    entry.handledBy = "app";
    const { marks, part, figures } = tracked.note;
    if ((marks.length > 0 || part) && entry.save === false && !entry.page) {
      return rewrite(route, tracked.note, (reply) => {
        if (!part) return doubledReply(reply, marks);
        return withoutPart(reply, part, marks, figures) ?? (figures && !figures.wrong.length && settings.quick ? withoutPart(reply, part, marks) : null);
      });
    }

    if (plannedFor(tracked.info) || entry.save === false) return route.fallback();
    const keep = async (response) => {
      const [status, headers] = [response.status(), response.headers()];
      const redirect = isRedirect({ status, headers });
      // WebKit refuses to be handed a redirect, so there that reply is of no use later on.
      const reply = redirect ? (engine === "webkit" ? null : "") : await response.text().catch(() => null);
      Object.assign(entry, { status, headers, reply });
    };
    // The reply has to be read before the page gets it: a page that moves on at once takes it
    // along. That means sending the request from here, where Playwright does not hand over what
    // is in a file, and only Chromium lets every kind of reply be passed back.
    const readable = request.postDataBuffer() === null || /json|urlencoded|^text\//.test(request.headers()["content-type"] ?? "");
    let response = null;
    if (engine === "chromium" && !readable) {
      entry.trouble = "It carries something other than text, such as a file, and the page moved on before its reply was read.";
    } else if (engine === "chromium" && !offline) {
      response = await resend(route, entry).catch((error) => void (entry.trouble = firstLine(error)));
      if (entry.refused) return void (tracked.note.blocked = entry.refused);
    }
    if (response) {
      await keep(response);
      return passOn(route, entry, response);
    }
    // Otherwise, or when only the browser can reach the app, it sends the request itself. Not
    // awaited: Playwright only lets a request go once this handler is done.
    hold(request.response().then(keep));
    return route.fallback();
  }

  /** A mocked reply has no server behind it. One that has was only passed along by the test. */
  async function noteReply(response) {
    const tracked = track(response.request());
    if (tracked === null) return;
    const { entry } = tracked;
    entry.status ??= response.status();
    if (entry.handledBy === "mock" && (response.fromServiceWorker() || (await response.serverAddr()) !== null)) entry.handledBy = "test";
    // Is there anything in this reply to get wrong? Then the one broken run is best spent on that.
    if (settings.quick && !plannedFor(tracked.info) && entry.save === false && /json/.test(response.headers()["content-type"] ?? "")) entry.changeable = wrongReply(await response.text()) !== null;
  }

  /** Holds the calls a test makes by itself to the same rule as the page's. @param {any} context an APIRequestContext */
  function guardCalls(context, baseURL) {
    const { fetch } = context;
    // Playwright's own post(), put() and the rest all go through this one.
    context.fetch = async function (target, options) {
      const info = test.info();
      const method = options?.method ?? (typeof target === "string" ? "GET" : target.method());
      const refuse = (url) => {
        if (/^(GET|HEAD|OPTIONS)$/i.test(method) || isTestHost(url, settings.hosts)) return;
        noteFor(info).blocked = new URL(url).hostname;
        throw new Error(`verify-flow: ${new URL(url).hostname} is not known as a test environment`);
      };
      const base = baseURL ?? info.project.use.baseURL;
      let url = ""; // one that cannot be read is Playwright's to complain about
      try {
        url = new URL(typeof target === "string" ? target : target.url(), base).href;
      } catch {}
      if (url) refuse(url);
      const response = await fetch.call(this, target, options);
      refuse(response.url()); // too late for this one, if a redirect took it there, but it is the last
      return response;
    };
    return context;
  }
  const { newContext: newCalls } = api;
  api.newContext = async function (...args) {
    return guardCalls(await newCalls.apply(this, args), args[0]?.baseURL);
  };

  /**
   * Did a page show the wrong figure? If none did, no test could have noticed it.
   * ponytail: looks once, when the test is over. Look on every page it leaves as well if tests end elsewhere.
   */
  async function lookForFigures(context) {
    const note = noteFor(test.info());
    if (!note.figures?.wrong.length) return;
    const texts = await Promise.all(context.pages().map((page) => page.evaluate(() => document.body.innerText).catch(() => "")));
    note.shown ||= texts.some((text) => showsFigure(text, note.figures.wrong));
  }

  /** Puts the one route under everything a context does. @param {any} context @param {string} engine @param {any} [options] */
  async function watch(context, engine, options) {
    const { close, setOffline } = context;
    const browsing = { engine, offline: Boolean(options?.offline), entered: false };
    context.setOffline = async function (offline) {
      browsing.offline = offline;
      return setOffline.call(this, offline);
    };
    // A test that ends on a click closes the page before its request is even noticed.
    context.close = async function (...reason) {
      await sleep(100);
      await Promise.race([Promise.all(pending), sleep(5_000)]);
      await Promise.race([lookForFigures(this).catch(() => {}), sleep(2_000)]);
      return close.apply(this, reason);
    };
    context.on("request", quietly(track));
    context.on("response", quietly(noteReply));
    // A test may end, or a server go away, halfway. The page then sees what it would have seen.
    await context.route("**/*", (route) => hold(handle(route, browsing).catch(() => route.fallback())));
    guardCalls(context.request, options?.baseURL);
    // Playwright 1.48 and later. What a socket carries cannot be told apart, so it is not opened at all.
    const plain = (url) => String(url).replace(/^ws/, "http");
    await context.routeWebSocket?.((url) => !isTestHost(plain(url), settings.hosts), (socket) => {
      if (!TELEMETRY.test(plain(socket.url()))) noteFor(test.info()).blocked = new URL(socket.url()).hostname;
      return socket.close();
    });
    const follow = (page) => {
      if (!context.routeWebSocket) {
        page.on("websocket", quietly((socket) => {
          if (!isTestHost(plain(socket.url()), settings.hosts) && !TELEMETRY.test(plain(socket.url()))) noteFor(test.info()).blocked = new URL(socket.url()).hostname; // open already, but the last
        }));
      }
      page.on("framenavigated", quietly((frame) => {
        if (frame === page.mainFrame() && frame.url() !== "about:blank") noteFor(test.info()).moves.push(Date.now());
      }));
      if (accepting()) liftMocks(page);
    };
    context.pages().forEach(follow); // a persistent one starts with a page
    context.on("page", follow);
    if (accepting()) liftMocks(context);
    return context;
  }

  for (const type of [chromium, firefox, webkit]) {
    for (const open of ["launch", "connect", "connectOverCDP"]) {
      const { [open]: original } = type;
      type[open] = async function (...args) {
        const browser = await original.apply(this, args);
        const { newContext } = browser;
        browser.newContext = async function (...options) {
          return watch(await newContext.apply(this, options), type.name(), options[0]);
        };
        for (const context of browser.contexts()) await watch(context, type.name());
        return browser;
      };
    }
    const { launchPersistentContext } = type;
    type.launchPersistentContext = async function (...args) {
      return watch(await launchPersistentContext.apply(this, args), type.name(), args[1]);
    };
  }
}

// The main process and the project's own web server inherit NODE_OPTIONS too, and have to be left
// alone. A test worker is the one that Playwright forked from its own files. Should that layout
// ever change, no traffic is seen and every verdict becomes "unproven", never "accepted".
if (settings && process.send && /[\\/]playwright[\\/]lib[\\/]/.test(process.argv[1] ?? "")) {
  watchBrowsers(createRequire(import.meta.url)(settings.playwright));
}

const firstLine = (error) => (error?.message ?? error?.value ?? "").replace(/\u001b\[[\d;]*m/g, "").split("\n")[0];
/** The first line, and for a check what it expected and what it got. */
const summaryOf = (error) => {
  const text = (error?.message ?? "").replace(/\u001b\[[\d;]*m/g, "");
  return [firstLine(error), ...text.split("\n").filter((line) => /^\s*(Expected|Received)\b.*?: /.test(line)).map((line) => line.trim().replace(/: +/, ": ").slice(0, 200))].join(" | ");
};
const placeOf = (at) => (at?.file ? `${relative(process.cwd(), at.file)}:${at.line}` : "");
const allSteps = (steps) => steps.flatMap((step) => [step, ...allSteps(step.steps)]);

export default class FlowReporter {
  rows = [];
  errors = [];
  blocked = new Set();
  /** Setup and teardown projects run alongside the tests, but are not flows to be judged. */
  support = new Set();

  onBegin(config, suite) {
    this.snapshots = config.updateSnapshots;
    this.suite = suite;
    for (const project of config.projects) for (const name of [...project.dependencies, project.teardown]) this.support.add(name);
  }

  onTestEnd(test, result) {
    const project = test.parent.project().name;
    const note = (result.annotations ?? test.annotations).findLast((a) => a.type === NOTE)?.description;
    const evidence = note ? JSON.parse(note) : { requests: [], moves: [], broke: false };
    if (evidence.blocked) this.blocked.add(evidence.blocked);
    if (this.support.has(project)) {
      if (result.status !== test.expectedStatus) this.errors.push(`${test.title}: ${firstLine(result.error)}`);
      return;
    }
    const checks = allSteps(result.steps).filter((step) => step.category === "expect");
    // For a test that ran out of time, Playwright says so first, and only then what it was waiting for.
    const error = result.errors.find((e) => e.location) ?? result.error;
    this.rows.push({
      id: idOf(project, test.titlePath().slice(2)),
      project,
      file: test.location.file,
      line: test.location.line,
      title: test.titlePath().slice(3).join(" › "),
      repeat: test.repeatEachIndex,
      status: result.status,
      took: result.duration,
      ok: result.status === test.expectedStatus,
      mustFail: test.expectedStatus === "failed",
      checks: checks.length,
      checkFailed: checks.some((step) => step.error && step.error.message === result.error?.message),
      asserts: checks.map((step) => ({ at: placeOf(step.location), title: step.title, ended: step.startTime.getTime() + step.duration })),
      lastCheck: checks.at(-1)?.title ?? "",
      error: summaryOf(error),
      failedAt: placeOf(error?.location),
      ...evidence,
    });
  }

  onError(error) {
    this.errors.push(firstLine(error));
  }

  onEnd() {
    const all = this.suite?.allTests() ?? [];
    const judged = all.filter((t) => !this.support.has(t.parent.project().name));
    writeFileSync(
      settings.out,
      JSON.stringify({
        rows: this.rows,
        tests: judged.map((t) => {
          const { name, use } = t.parent.project();
          return { id: idOf("", t.titlePath().slice(2)), title: t.titlePath().slice(3).join(" › "), project: name, browser: use.browserName ?? use.defaultBrowserType ?? "chromium" };
        }),
        addresses: [...new Set(all.map((t) => t.parent.project().use.baseURL).filter(Boolean))],
        unrun: judged.filter((t) => t.results.length === 0).length,
        errors: this.errors,
        blocked: [...this.blocked],
        snapshots: this.snapshots,
      }),
    );
  }
}
