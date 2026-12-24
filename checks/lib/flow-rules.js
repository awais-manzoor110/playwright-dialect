// What verify-flow.js decides, kept apart from how it drives Playwright so that
// check-verify.js can assert it without a browser.

import { randomUUID } from "node:crypto";

/** Requests that are rarely the point of a flow. Only skipped when nobody named the request. */
const INCIDENTAL =
  /[/_.-](log-?in|log-?out|sign-?in|sign-?out|auth|oauth2?|sessions?|tokens?|csrf|search|analytics|telemetry|metrics|track(ing)?|heartbeat)([/_.\s-]|$)/i;
const UUID = /^[\da-f]{8}-([\da-f]{4}-){3}[\da-f]{12}$/i;
/** Trackers get nothing from a verifier. They are cut off without a word, wherever they live. */
export const TELEMETRY = /google-analytics|googletagmanager|sentry|segment\.(io|com)|posthog|datadog|newrelic|hotjar|[/_.-](analytics|telemetry|metrics|collect|track(ing)?|envelope|beacon|heartbeat)([/_.?-]|$)/i;
/**
 * How much longer than on a healthy app a test may take once its request is broken, in ms. One that waits for
 * what will never come would otherwise sit out its own limit, often minutes, in every broken run.
 * ponytail: the same for every project. A test that swallows a longer wait and then passes would look red; the
 * report says where a test was stopped. Make it a flag if that bites.
 */
export const PATIENCE = 60_000;
/** Headers that describe one particular reply, or would put the page in another run's session. */
const NOT_REPLAYED = /^(set-cookie|date|age|expires|etag|last-modified|connection|keep-alive|transfer-encoding|content-(length|encoding))$/;

/** Order numbers, uuids, slugs with a counter: values that differ from one run to the next. */
const looksGenerated = (text) => /^\d+$/.test(text) || (text.length >= 6 && /\d/.test(text));

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** `POST /api/orders/8f3a21c7`, `/api/orders/:orderId` and `/api/orders/{id}` are the same request. */
export const normalise = (key) => key.replace(/(?<=\/)[^/\s]+/g, (part) => (/^[:{[]/.test(part) || looksGenerated(part) ? ":id" : part));

/**
 * The verifier writes to whatever it is pointed at, so it only trusts an address that cannot be
 * anyone's live app: this machine. Companies run production on private networks too.
 * @param {string} url @param {string[]} [allowed] hosts someone vouched for
 */
export function isTestHost(url, allowed = []) {
  if (!/^https?:/.test(url)) return true; // about:blank, data:, file:
  const { hostname } = new URL(url);
  return allowed.includes(hostname) || /^127\.[\d.]+$|^\[::1\]$|^host\.docker\.internal$|(?:^|\.)(?:localhost|test)$/.test(hostname);
}

/**
 * Names a request the way a person would, or returns null for anything that is not app data.
 * `save` is null when a GraphQL call does not carry its query text, so nobody can tell; `page` marks
 * a page load, which only counts when someone names it.
 * @param {{ method: string, url: string, type: string, body: string | null }} request
 * @returns {{ key: string, save: boolean | null, page: boolean } | null}
 */
export function nameRequest({ method, url, type, body }) {
  let save = !/^(GET|HEAD|OPTIONS)$/.test(method);
  const page = type === "document";
  if (type !== "fetch" && type !== "xhr" && !page) return null;
  const key = normalise(`${method} ${new URL(url).pathname}`);
  const operations = [parse(body)].flat().filter((o) => typeof (o?.query ?? o?.operationName) === "string");
  if (!save || operations.length === 0) return { key, save, page };
  // GraphQL sends reads and saves to one address, so the operation has to be part of the name.
  const names = operations.map((o) => o.operationName ?? o.query?.match(/\b(?:mutation|query)\s+(\w+)/)?.[1]);
  save = operations.every((o) => o.query) ? operations.some((o) => /^\s*mutation\b/m.test(o.query)) : null;
  return { key: [key, ...names.filter(Boolean)].join(" "), save, page };
}

/**
 * Is this the request that was named? A query in the name has to match as well, because some apps
 * tell a save from a ping by nothing else: `POST /ajax.php?action=save`.
 * @param {{ key: string, path: string }} request @param {string} named
 */
export function isNamed(request, named) {
  const [, before, query = "", after] = /^([^?]*)(?:\?(\S*))?(.*)$/.exec(named);
  const sent = new URLSearchParams(request.path.split("?")[1]);
  return request.key === before + after && [...new URLSearchParams(query)].every(([name, value]) => sent.getAll(name).includes(value));
}

/** Null, for a request the app never answered, is not success either. */
const succeeded = (request) => request.status >= 200 && request.status < 400;

/** The app said no, or the test had a mock say so. A mock that cuts the line leaves no status. */
export const wasRefused = (request) => request.status >= 400 || (request.status === null && request.handledBy === "mock");

/** Sent to the app itself, and not known to be beside the point. */
const isOwn = (request) => !request.foreign && !(request.page && request.save === false) && !INCIDENTAL.test(request.key);

/** The browser is sent elsewhere with a GET. After a 307 or 308 it would send the save again. */
export const isRedirect = ({ status, headers }) => [301, 302, 303].includes(status) && Boolean(headers?.location);

/**
 * The request a test stands or falls on: the one that was named or, failing that, the last
 * successful save, then a refused one, then the last successful read, then anything it sent.
 * @param {any[]} requests in the order the test made them
 * @param {string | null} named
 * @param {string} [mode]
 */
export function chooseRequest(requests, named, mode = "") {
  const last = (test) => requests.findLast(test) ?? null;
  const wanted = mode === "refused" ? wasRefused : succeeded;
  if (named) return last((r) => isNamed(r, named) && wanted(r)) ?? last((r) => isNamed(r, named));
  return (
    last((r) => r.save && isOwn(r) && succeeded(r)) ??
    last((r) => r.save && isOwn(r)) ??
    last((r) => r.save === false && isOwn(r) && succeeded(r)) ??
    last((r) => r.save)
  );
}

/** What the test had sent by the time it made `request`, newest first, so `request` itself is 0. */
export const sentBy = (requests, request) =>
  requests
    .slice(0, requests.indexOf(request) + 1)
    .filter((r) => r.save !== false)
    .map(({ path, body }) => ({ path, body }))
    .reverse();

/** The same request in each healthy run where it worked and its reply could be recorded. */
export const repliesTo = ({ key, nth }, runs) =>
  runs.flatMap(({ requests }) =>
    requests
      .filter((r) => r.key === key && r.nth === nth && succeeded(r) && typeof r.reply === "string")
      .map((r) => ({ status: r.status, headers: r.headers, reply: r.reply, sent: sentBy(requests, r) })),
  );

/** Every value in those requests, by where it was sent: `0.body.customer.name` → `ava-41`. */
function inputs(sent) {
  const found = new Map();
  const visit = (value, at) => {
    if (value !== null && typeof value === "object") for (const [k, v] of Object.entries(value)) visit(v, `${at}.${k}`);
    else found.set(at, String(value));
  };
  const upload = /name="([^"]+)"\r\n\r\n([^\r]*)\r\n/g; // the typed fields of a form that also carries a file
  sent.forEach(({ path, body }, i) => {
    visit(path.split(/[/?&=]/), `${i}.path`); // where the id is of a record being edited
    const text = body ?? "";
    visit(parse(text) ?? Object.fromEntries([...new URLSearchParams(text), ...[...text.matchAll(upload)].map(([, k, v]) => [k, v])]), `${i}.body`);
  });
  return found;
}

/** A value of the same shape that belongs to nothing. */
function invent(piece) {
  // A time or an amount is not an identity, and a malformed one would break the page instead.
  if (/^\d{4}-\d\d-\d\d|^-?\d+\.\d+$/.test(piece)) return piece;
  if (UUID.test(piece)) return randomUUID();
  if (/^\d+$/.test(piece)) return String(BigInt(piece) + 7_000_000n).padStart(piece.length, "0");
  return /\d/.test(piece) ? piece.replace(/\d/g, (d) => String((Number(d) + 5) % 10)) : [...piece].reverse().join("");
}

/**
 * A reply that says "saved" about a record that does not exist.
 *
 * Replaying a healthy reply is not enough: it names a real record, which a test sharing an
 * account would then find, and it echoes what that other run typed in. Two healthy runs show
 * which is which. Parts equal in both are fixed and stay; parts the test sent itself are taken
 * from the current run; whatever still differs was made up by the app, and is invented anew.
 *
 * ponytail: an amount worked out from random input (quantity × price) comes out as it was in the
 * other run, so the test goes red for that. Compare amounts by field if random quantities get common.
 * @param {{ status: number, headers: Record<string, string>, reply: string, sent: any[] }[]} runs
 * @param {{ path: string, body: string | null }[]} sentNow
 * @returns {{ status: number, headers: Record<string, string>, body: string }}
 */
export function unsavedReply([first, second], sentNow) {
  const now = inputs(sentNow);
  const [typedFirst, typedSecond] = [inputs(first.sent), inputs(second.sent)];
  const swapped = new Map();

  /** Splits a text into words, after putting this run's names and titles where that run's were. */
  const words = (text, typed) =>
    [...typed]
      .filter(([at, value]) => value.length > 2 && !/^\d+$/.test(value) && now.has(at) && now.get(at) !== value)
      .sort(([, a], [, b]) => b.length - a.length)
      .reduce((out, [at, value]) => out.replaceAll(value, now.get(at)), text)
      .split(/(\d{4}-\d\d-\d\dT[\d:.]+|[\w.-]+)/); // odd positions hold the words

  const rewrite = (text, otherText = "") => {
    const ours = words(text, typedFirst);
    const theirs = words(otherText, typedSecond);
    const aligned = ours.length === theirs.length;
    const known = new Set(theirs); // for replies of different lengths, such as a list that grew
    return ours
      .map((word, i) => {
        if (i % 2 === 0 || (aligned ? word === theirs[i] : known.has(word))) return word;
        const typed = [...typedFirst].find(([at, value]) => value === word && now.has(at) && (!aligned || typedSecond.get(at) === theirs[i]));
        if (typed) return now.get(typed[0]);
        if (!aligned && !looksGenerated(word)) return word;
        if (!swapped.has(word)) swapped.set(word, invent(word));
        return swapped.get(word);
      })
      .join("");
  };

  const headers = Object.entries(first.headers).filter(([name]) => !NOT_REPLAYED.test(name));
  return {
    status: first.status,
    headers: Object.fromEntries(headers.map(([name, value]) => [name, rewrite(value, second.headers[name])])),
    body: rewrite(first.reply, second.reply),
  };
}

/** What an app calls a value that it hands out itself, and that a test therefore cannot know. */
const HANDED_OUT = /(^|[_-])(id|uuid|guid|no|nr|number|ref|reference|slug)$|(I[dD]|Uuid|Guid|No|Nr|Number|Ref|Reference|Slug)$/;

/**
 * One healthy run shows no difference between what is fixed and what the app made up, so this guesses the second:
 * the same reply, with other values where the app hands them out. For `unsavedReply`, which needs two. It goes by the
 * names of the fields, and may be wrong: once there is a second real run, `sameFault` says whether it was.
 * @param {{ status: number, headers: Record<string, string>, reply: string, sent: any[] }} run
 */
export function twinOf(run) {
  const made = new Set();
  const note = (value, name) => {
    if (value !== null && typeof value === "object") for (const [k, v] of Object.entries(value)) note(v, Array.isArray(value) ? name : k);
    else if (HANDED_OUT.test(name)) for (const word of String(value).match(/[\w.-]+/g) ?? []) if (looksGenerated(word)) made.add(word);
  };
  const reply = parse(run.reply);
  note(reply, "");
  for (const word of `${run.reply} ${run.headers.location ?? ""}`.match(/[\w-]+/g) ?? []) if (UUID.test(word)) made.add(word);
  for (const word of (run.headers.location ?? "").split(/[/?&=#]/)) if (looksGenerated(word)) made.add(word);
  // A number the test typed in has to differ as well, or it would pass for a fixed one.
  const typed = new Set([...inputs(run.sent).values()].filter((value) => /^\d+$/.test(value)));
  const other = (text) => text.replace(/[\w.-]+/g, (word) => (made.has(word) || typed.has(word) ? invent(word) : word));
  // Only by name for a number: an amount may happen to be the same as an id.
  const change = (value, name) => {
    if (Array.isArray(value)) return value.map((v) => change(v, name));
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, change(v, k)]));
    if (typeof value === "string") return other(value);
    return typeof value === "number" && (typed.has(String(value)) || (HANDED_OUT.test(name) && made.has(String(value)))) ? Number(invent(String(value))) : value;
  };
  return {
    ...run,
    headers: { ...run.headers, ...(run.headers.location && { location: other(run.headers.location) }) },
    reply: reply === null ? other(run.reply) : JSON.stringify(change(reply, "")),
    sent: run.sent.map(({ path, body }) => ({ path: other(path), body: body === null ? null : other(body) })),
  };
}

/** Which words of a reply does `unsavedReply` make up, given these two runs? */
function madeUpBy([first, second]) {
  if (!second) return "";
  const lost = unsavedReply([first, second], first.sent);
  const mask = (before = "", after = "") => {
    const [old, now] = [before, after].map((text) => text.match(/[\w.-]+/g) ?? []);
    return old.length === now.length ? old.map((word, i) => (word === now[i] ? "." : "x")).join("") : after;
  };
  return `${mask(first.reply, lost.body)} ${mask(first.headers.location, lost.headers.location)}`;
}

/**
 * Was a test broken the way it should have been, now that a second real run has shown what the app makes up?
 * An app that starts afresh for each run hands out the same number twice, which then looks fixed. The replies that
 * other tests got since, from one and the same app, show that it is not.
 * @param {any} tried @param {any} right @param {any[]} [others]
 */
export function sameFault(tried, right, others = []) {
  if (!["kind", "key", "part", tried.read ? "move" : "nth"].every((name) => tried[name] === right[name])) return false;
  if (!["lose", "accept"].includes(tried.kind)) return true;
  const [guess, real] = [madeUpBy(tried.runs), madeUpBy(right.runs)];
  if (guess.length !== real.length) return false;
  const differs = others.map((other) => madeUpBy([right.runs[0], other])).filter((mask) => mask.length === guess.length);
  return [...guess].every((mark, i) => mark === real[i] || (mark === "x" && differs.some((mask) => mask[i] === "x")));
}

/** What of a healthy run may be written to disk: no cookies, and nothing that was typed or answered at a sign-in. */
export const forKeeping = (row) => ({
  ...row,
  requests: row.requests.map((request) => ({
    ...request,
    ...(INCIDENTAL.test(request.key) && { body: null, reply: null }),
    ...(request.headers && { headers: Object.fromEntries(Object.entries(request.headers).filter(([name]) => !NOT_REPLAYED.test(name))) }),
  })),
});

/**
 * The reply to a read, with every name and number in it changed. Null when there is nothing to change.
 * @param {string} text
 */
export function wrongReply(text) {
  const wrong = (value, key = "") => {
    // One row more, not less: a check that there is anything at all has to stay green.
    if (Array.isArray(value)) return [...value, ...value.slice(-1)].map((item) => wrong(item));
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wrong(v, k)]));
    if (typeof value === "number") return value + 7;
    if (typeof value === "boolean") return !value;
    // A date that is none, or a type the client does not know, would break the page instead.
    if (typeof value !== "string" || key.startsWith("__") || /^\d{4}-\d\d-\d\d/.test(value)) return value;
    return /\d/.test(value) ? value.replace(/\d/g, (d) => String((Number(d) + 5) % 10)) : [...value].reverse().join("");
  };
  const reply = parse(text);
  const changed = JSON.stringify(wrong(reply));
  return reply === null || changed === JSON.stringify(reply) ? null : changed;
}

/**
 * What the app itself gave a new record, such as its order number: the values that differ between two
 * healthy replies and were not typed in. That is how the record can be found in a later reply. After one healthy
 * run, `reply` itself is the second.
 * @param {any[]} runs @param {string} reply @param {{ path: string, body: string | null }[]} sentNow
 */
export function marksOf(runs, reply, sentNow) {
  const [first, second, now] = [runs[0].reply, runs[1]?.reply ?? reply, reply].map((text) => inputs([{ path: "", body: text }]));
  const typed = new Set(inputs(sentNow).values());
  return [...now].filter(([at, value]) => first.get(at) !== second.get(at) && !typed.has(value) && looksGenerated(value) && value !== invent(value)).map(([, value]) => value);
}

/**
 * A later reply in which every record that carries one of those marks is there twice, the second time
 * under a number of its own. Null when it holds no such record.
 * @param {string} text @param {string[]} marks
 */
export function doubledReply(text, marks) {
  let found = false;
  const double = (value) => {
    if (Array.isArray(value)) {
      return value.flatMap((item) => {
        const carried = item !== null && typeof item === "object" ? marks.filter((m) => Object.values(item).some((v) => String(v) === m)) : [];
        if (carried.length === 0) return [double(item)];
        found = true;
        return [item, JSON.parse(carried.reduce((out, mark) => out.replaceAll(mark, invent(mark)), JSON.stringify(item)))];
      });
    }
    return value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, double(v)])) : value;
  };
  const doubled = double(parse(text));
  return found ? JSON.stringify(doubled) : null;
}

/** `with payment`, as a contract puts it → `payment`: what has to be kept along with the record. */
export const partOf = (mode = "") => /^with ([\w-]+)$/.exec(mode)?.[1] ?? null;

/** `payment_id` and `paymentId`, but not `paid`. No test can know what an id should be. */
const ID_NAME = /(^|_)id$|I[dD]$/;
/** "42.00" or "$1,234.50". A whole number in quotes is more often an id, or the end of a card number. */
const MONEY = /^\D{0,4}\d[\d.,]*[.,]\d+\D{0,4}$/;
/**
 * 42 → 80142. It ends as it did, so a check that only looks for "42" somewhere does not notice. It shows in cents and in
 * whole dollars, is hardly on the page by chance, not even for 0, and leaves a time in milliseconds a valid date.
 */
const misstate = (value) => value.replace(/\d/, "801$&");
/** An amount by its digits alone, because a page may show 4250 as $42.50 and 42 as $42.00. */
const digitsOf = (figure) => String(figure).replace(/\D/g, "").replace(/0+$/, "");

/** Does a page show one of these figures, however it writes them? @param {string} text @param {(string | number)[]} figures */
export function showsFigure(text, figures) {
  const wanted = new Set(figures.map(digitsOf));
  return (text.match(/\d[\d.,'’\u00a0\u202f]*/g) ?? []).some((shown) => wanted.has(digitsOf(shown)));
}

/**
 * A later reply in which a record that was saved lacks one part, such as an order without its payment.
 * That is the bug where one call has to save two things, and only one of them lands. Other records
 * keep theirs, or a test that looks at the wrong one would seem to notice. Null when there is no such part in it.
 *
 * Given `figures`, the part is there but its figures are wrong, such as a payment of another amount. The wrong
 * ones are added to `figures.wrong`. A number that differs per run may be an id, so it is left alone, and its
 * name is added to `figures.skipped`. Null when nothing could be made wrong.
 *
 * ponytail: every figure in the part goes wrong at once, so a test may notice another one than the amount.
 * Naming the amount itself, (with amount), settles that. A whole amount that differs per run is skipped too;
 * compare it with what the test typed in if random quantities get common.
 * @param {string} text @param {string} part @param {string[]} marks what the record is known by; none means any record
 * @param {{ wrong: (string | number)[], skipped: string[] } | null} [figures]
 */
export function withoutPart(text, part, marks, figures = null) {
  let gone = 0;
  const isObject = (value) => value !== null && typeof value === "object";
  const isEmpty = (value) => value === null || value === "" || value === false || (Array.isArray(value) && value.length === 0);
  const isMark = (value) => marks.includes(String(value));
  const mentions = (value) => (isObject(value) ? Object.values(value).some(mentions) : isMark(value));
  /** Is it about this record, rather than a list with this record somewhere in it? */
  const isAbout = (value) => !Array.isArray(value) && Object.values(value).some((v) => (isObject(v) ? isAbout(v) : isMark(v)));
  const each = (value, change) => (Array.isArray(value) ? value.map((v) => change(v)) : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, change(v, k)])));
  const wrong = (value, key = part) => {
    if (isObject(value)) return each(value, wrong);
    const isFigure = typeof value === "number" || (typeof value === "string" && MONEY.test(value));
    if (!isFigure || ID_NAME.test(key)) return value;
    if (isMark(value)) {
      figures.skipped.push(key);
      return value;
    }
    gone += 1;
    const other = typeof value === "number" ? Number(misstate(String(value))) : misstate(value);
    figures.wrong.push(other);
    return other;
  };
  const strip = (value, key) => {
    if (key === part && !isEmpty(value)) {
      if (figures) return wrong(value);
      gone += 1;
      return Array.isArray(value) ? [] : typeof value === "boolean" ? false : null;
    }
    return isObject(value) ? each(value, strip) : value;
  };
  const visit = (value, key) => {
    if (!isObject(value)) return value;
    if (key === part && Array.isArray(value) && value.some(mentions)) {
      if (figures) return value.map((row) => (mentions(row) ? wrong(row) : row));
      gone += 1; // rows of their own, that say which record they belong to
      return value.filter((row) => !mentions(row));
    }
    const before = gone;
    const inside = each(value, visit);
    return gone === before && isAbout(value) ? strip(value) : inside;
  };
  const reply = (marks.length > 0 ? visit : strip)(parse(text));
  return gone > 0 ? JSON.stringify(reply) : null;
}

// ---- verdicts -------------------------------------------------------------

const verdict = (kind) => (reason, note = "") => ({ verdict: kind, reason, note });
export const accept = verdict("accepted");
export const reject = verdict("rejected");
export const unproven = verdict("unproven");

/**
 * A read, a tracker or a save the app refused anyway may be beside the point. When nobody named
 * it, silence about it is no proof of a bad test.
 */
const blame = (request, named) => (named || (request.save !== false && isOwn(request) && succeeded(request)) ? reject : unproven);

/** What can be done to a request, given what it did on a healthy app, and how a report puts it. */
const FAULTS = {
  fail: "fails",
  lose: "only pretends to save",
  twice: "is saved twice",
  partial: "is kept without its other part",
  misstated: "is kept with its other part wrong",
  wrong: "answers with other names and numbers",
  accept: "is accepted after all",
};

/**
 * Only what can tell more than the others, because each costs a run. A save that fails is not among them: nothing
 * is kept then either, and the page says so as well, so whoever misses that also misses a lost one.
 *
 * `quick` leaves only the one that is hardest to notice. Who sees a second order, or a wrong amount, also sees that
 * there is none. A part without a figure to get wrong is left out instead, in that same run.
 * @param {any} request @param {string} [mode] @param {boolean} [quick] @returns {(keyof typeof FAULTS)[]}
 */
export function faultsFor(request, mode = "", quick = false) {
  if (quick) {
    const [first, ...others] = faultsFor(request, mode);
    if (first !== "fail" || others.length === 0) return [others.at(-1) ?? first];
    return [request.changeable || (typeof request.reply === "string" && wrongReply(request.reply) !== null) ? "wrong" : "fail"];
  }
  if (wasRefused(request)) return ["accept"];
  if (!succeeded(request)) return ["fail"];
  if (request.save === false) return request.page ? ["fail"] : ["fail", "wrong"]; // a page the server writes has no values to change
  return mode === "once" ? ["lose", "twice"] : partOf(mode) ? ["lose", "partial", "misstated"] : ["lose"];
}

/** The checks a test makes after the request once it has gone to look again: a reload, another page, another user. */
function laterChecks(run, request) {
  const moved = run.moves.find((time) => time > request.at);
  return moved === undefined ? [] : run.asserts.filter((check) => check.ended >= moved);
}

/**
 * First half: what a healthy app shows. Returns a verdict, or the request worth breaking.
 * @param {any[]} runs one row per healthy run of one test
 * @param {{ key: string | null, mode?: string, lasts?: boolean }} wanted the request that matters and what
 *   to expect of it, see flow-contract.js. `lasts` is there when a contract asks for this test: does it
 *   promise something that can still be found later?
 * @returns {{ verdict: string, reason: string, note: string, settled?: boolean } | { request: any, replies: any[] }}
 */
export function judgeHealthy(runs, { key: named, mode = "", lasts }) {
  const inContract = lasts !== undefined;
  const [{ mustFail, requests }] = runs;
  const skipped = runs.filter((r) => r.status === "skipped").length;
  if (skipped > 0) return unproven(`It was skipped in ${skipped} of ${runs.length} healthy runs, so it was not checked.`);
  if (mustFail && runs.some((r) => r.status === "passed")) {
    return reject("Marked test.fail(), but it passed. The check inside it cannot go red, so it proves nothing in any other test either.");
  }
  const bad = runs.filter((r) => !r.ok);
  if (bad.length === runs.length) {
    return reject(`It failed ${runs.length === 1 ? "on a healthy app" : `all ${runs.length} healthy runs`}, so either the test is wrong or the app is. ${bad[0].failedAt} ${bad[0].error}`);
  }
  if (bad.length > 0) {
    return reject(
      `It failed ${bad.length} of ${runs.length} healthy runs, side by side with its own copies. If it passes alone, those copies are fighting over one account or record. ${bad[0].error}`,
    );
  }
  if (mustFail) {
    const elsewhere = runs.find((r) => !r.checkFailed);
    return elsewhere
      ? unproven(`Marked test.fail(), but it never got as far as a failing check: ${elsewhere.error}`)
      : accept("Marked test.fail(), and its check does fail, so that check is able to go red.");
  }

  if (inContract && runs[0].checks === 0) return reject("It runs no assertion, so it cannot show what the contract promises. Falling over at a click is not a check.");
  // The contract said beforehand that there is nothing to break, so this is as far as it gets.
  if (mode === "none") return { ...unproven("It passes, and needs no request, so nothing can be broken from outside. Read it."), settled: true };
  if (mode === "never sent") {
    return runs.some((run) => run.requests.some((r) => isNamed(r, named)))
      ? reject(`${named} was sent, and the point is that it never is.`)
      : { ...unproven(`It passes, and ${named} was never sent, as it should be. That leaves nothing to break, so read it.`), settled: true };
  }
  const request = chooseRequest(requests, named, mode);
  if (request === null) {
    const sent = [...new Set(requests.filter((r) => !r.page || r.save).map((r) => r.key))].join(", ");
    return unproven(
      `The page never sent ${named ?? "anything that looks like a step in a flow"}, so there was nothing to break.${sent && ` It did send ${sent}.`}`,
    );
  }
  if (mode === "read-only") request.save = false;
  if (inContract && mode !== "refused" && wasRefused(request)) {
    return reject(`${request.key} was refused (${request.status ?? "by a mock"}), while the contract expects it to work. If the refusal is the point, the contract has to say (refused).`);
  }
  if (request.save !== false || wasRefused(request)) request.later = laterChecks(runs[0], request).map((check) => check.at);
  if (lasts && request.later?.length === 0) {
    return reject(`It never looks again after ${request.key}: no reload, other page or other user before its last check. So what the contract says under **Lasts** is not tested.`);
  }
  if (wasRefused(request)) return { request, replies: [] }; // whoever refused it, what matters is what the page makes of that
  if (mode === "refused") {
    return reject(`The app accepted ${request.key}, which it should have refused. Either the test never gets it refused, or the app has a bug.`);
  }
  if (request.handledBy === "mock" && succeeded(request)) {
    return blame(request, named)(`${request.key} is answered by a mock, so the app never had to handle it.`);
  }
  if (request.handledBy !== "app") {
    return unproven(`The test intercepts ${request.key} itself, which leaves nothing here to break.`);
  }
  let replies = repliesTo(request, runs);
  // An app that saves by itself does not do so equally often in every run. What can be compared then is the
  // last time, and what has to be broken is everything from the earliest of those on.
  const finals = runs.map((run) => run.requests.findLast((r) => r.key === request.key && (!named || isNamed(r, named)) && succeeded(r)));
  if (request.save !== false && finals.every(Boolean) && new Set(finals.map((r) => r.nth)).size > 1) {
    replies = finals.flatMap((final, i) => repliesTo(final, [runs[i]]));
    Object.assign(request, { nth: Math.min(...finals.map((r) => r.nth)), varies: true });
  }
  if (faultsFor(request).includes("lose") && replies.length < Math.min(2, runs.length)) {
    return unproven(`The reply to ${request.key} could not be recorded, so a lost save could not be imitated. ${request.trouble ?? "If this was not Chromium, try it there."}`);
  }
  return { request, replies };
}

/**
 * Second half: what happened when that request was broken. `runs` hold the fault's index in
 * `repeat`, and `broke` once the fault was really applied. In the repeats after the last fault
 * nothing was broken, so going red there takes the meaning out of every other red. `limited` says that the
 * verifier shortened the time the test had, see PATIENCE.
 * With `quick` there is one fault, see `faultsFor`.
 * @param {any} request @param {any[]} runs @param {{ key: string | null, mode?: string }} wanted @param {boolean} [quick]
 */
export function judgeBroken(request, runs, { key: named, mode = "" }, quick = false) {
  const { key } = request;
  const assumed = named ? "" : ` ${key} was assumed to be the request that matters; name another with --request.`;
  const seen = {};
  const notes = [];
  const faults = faultsFor(request, mode, quick);
  const part = partOf(mode);
  const noteSkipped = (figures) => {
    const skipped = [...new Set(figures?.skipped)];
    if (skipped.length > 0) notes.push(`No wrong figure was tried in the ${part}, because every number in it differs per run, as an id does: ${skipped.join(", ")}. If one of them is an amount, nothing shows that the test would notice a wrong one. Have the test use a fixed price and quantity, so that it is the same every time.`);
  };
  if (quick && faults[0] === "misstated" && !runs[0]?.figures?.wrong.length) {
    faults[0] = "partial"; // no figure to get wrong, so the part was left out
    noteSkipped(runs[0]?.figures);
  }
  const phrase = (fault) => FAULTS[fault].replace("other part", part ?? "");
  const intact = runs.filter((r) => r.repeat >= faults.length);
  const fell = intact.find((r) => ["failed", "timedOut"].includes(r.status));
  const noProof =
    fell &&
    reject(
      `It passed at first, but failed on a healthy app among its broken runs, so going red proves nothing. It is flaky, needs a test that runs before it, or trips over what a failed run leaves behind: each run has to set up what it needs. ${fell.failedAt} ${fell.error}`,
    );
  for (const [index, fault] of faults.entries()) {
    const tries = runs.filter((r) => r.repeat === index && r.broke && ["passed", "failed", "timedOut"].includes(r.status));
    if (tries.length === 0) {
      if (fault === "wrong" && !quick) continue; // not JSON, or nothing in it: that it can fail is all there is to show
      if (fault === "misstated") {
        noteSkipped(runs.find((r) => r.repeat === index)?.figures);
        continue;
      }
      if (runs.some((r) => r.repeat === index && r.turnedAway)) {
        notes.push(`The app turns a second copy of ${key} away itself, and no list the page read later held the record, so nothing shows whether the test would notice two. Make sure it counts them.`);
        continue;
      }
      if (fault === "partial") {
        return noProof || unproven(`After ${key}, the page was never sent a "${part}" of that record, so there was none to leave out. Use the name it has in the app's own replies, and have the test open a page that fetches it.`);
      }
      return noProof || unproven(
        `${key} was not sent again when the test was re-run, so it could not be broken.${assumed}`,
      );
    }
    [seen[fault]] = tries;
    const cut = tries.find((r) => r.status === "timedOut" && r.limited);
    if (cut) notes.push(`When ${key} ${phrase(fault)}, the test was stopped${cut.failedAt && ` at ${cut.failedAt}`}, still waiting ${PATIENCE / 1000} seconds after a healthy run would have been over. Read whether that wait could have ended well.`);
    const green = tries.find((r) => r.status === "passed");
    if (!green) continue;
    if (fault === "misstated" && !green.shown) {
      delete seen[fault];
      notes.push(`The ${part} was also kept with a wrong figure, and the test stayed green. No page showed that figure when the test ended. If one does, end the test there and check the exact figure.`);
      continue;
    }
    if (green.doubt) return unproven(`${green.doubt} The test stayed green, which may be right.`);
    if (request.varies) return unproven(`${key} is not sent equally often in every run, so earlier saves were broken along with the last. The test stayed green, which may be right.`);
    const silent = green.checks === 0 ? " It runs no assertion at all." : "";
    return blame(request, named)(
      {
        fail: `${key} failed with a 500 and the test stayed green.`,
        lose: `${key} answered as if it had saved, but saved nothing, and the test stayed green.`,
        twice: `${key} was saved twice and the test stayed green.`,
        partial: `${key} was saved without its ${part}, while its own reply said that all went well, and the test stayed green.`,
        misstated: `${key} was saved with a wrong figure in its ${part}, the page showed it, and the test stayed green.`,
        wrong: `${key} answered with other names and numbers, and the test stayed green.`,
        accept: `${key} was accepted instead of refused, and the test stayed green.`,
      }[fault] +
        silent +
        (/\bnot\b|toBeHidden|toBeEmpty/.test(green.lastCheck) ? ABSENCE : "") +
        ({
          lose: ` Either it never looks where the result is kept (after a reload, or as the next person who needs it), or it finds what an earlier run left there. If the request only reads or calculates, name it as "${key} (read-only)".`,
          twice: " Count the records it leaves behind.",
          partial: ` Check the ${part} where it is kept as well: after a reload, or on the page that lists it.`,
          misstated: " Check the exact figure, such as the amount, not only that there is one.",
          wrong: " Check what the page shows, not only that it shows something.",
        }[fault] ?? "") +
        assumed,
    );
  }
  if (noProof) return noProof;
  if (Object.keys(seen).length === 0) return unproven(notes.join(" ")); // what was tried could not be seen by any test
  if (!intact.some((r) => r.status === "passed")) return unproven("It was not run on a healthy app among its broken runs, so nothing shows that it went red for the fault.");
  const { lose, partial, accept: accepted } = seen;
  if (partial?.marks.length === 0) notes.push(`The reply to ${key} holds nothing to tell the new record by, so the ${part} was left out of every record.`);
  if (request.varies) notes.push(`${key} is not sent equally often in every run, so earlier saves were broken along with the last. See whether it went red at the step this is about.`);
  // The first red check ends a test, so what comes after it has not been seen to notice anything.
  const cutShort = [lose ?? accepted].find((run) => run && request.later?.length > 0 && !run.requests.some((r) => isNamed(r, named ?? key) && laterChecks(run, r).length > 0));
  if (cutShort) {
    notes.push(`It went red at ${cutShort.failedAt || "an earlier step"}, before it looked again, so these later checks were not seen to fail: ${[...new Set(request.later)].join(", ")}. Read them.`);
  }
  if (request.page && request.save === false) notes.push(`${key} is a page the server writes, so only a page that fails could be imitated, not one with wrong contents.`);
  else if (quick && seen.fail && request.save === false) notes.push(`The reply to ${key} held nothing that could be changed, so it only failed. Read whether the test checks what the page shows.`);
  // The message after a redirect is the server's own, so a lost save goes without it.
  const lostAt = lose?.requests.find((r) => isNamed(r, named ?? key))?.at ?? 0;
  if (lose && isRedirect(request) && lose.asserts.filter((check) => check.ended >= lostAt).length <= 1) {
    notes.push(`The app answers ${key} with a redirect, so a "saved" message comes from the server and was missing too. Make sure the test checks the saved record, not only that message.`);
  }
  return accept(`Goes red when ${key} ${Object.keys(seen).map(phrase).join(", and when it ")}.`, notes.join(" "));
}

const ABSENCE = " A check that something is absent also passes on an empty page. Give the same user something that has to be there, check that first, and then that the other is not.";

/** What breaking a save cannot show. A read that was broken has shown it: something had to be there. */
export const absenceNote = (row, request) =>
  /\bnot\b|toBeHidden|toBeEmpty/.test(row.lastCheck) && request?.save !== false ? `It ends by checking that something is absent.${ABSENCE}` : "";
