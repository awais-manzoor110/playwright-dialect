#!/usr/bin/env node
// Asserts what verify-flow.js decides. The decisions need no browser, so `npm test` covers them
// without a dependency. Given a project that has Playwright, it also runs the real thing over
// examples/flow, where every title starts with the verdict it has to get. Do that after a
// Playwright upgrade: lib/flow-probe.js leans on how Playwright starts its workers.
//
// Usage:
//   node checks/check-verify.js                   # the decisions
//   node checks/check-verify.js <project-dir>     # and end to end, on that project's Playwright
//
// Exit 0 = every verdict as expected, 1 = at least one is not.

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parseContract, parseRequest, scenarioOf } from "./lib/flow-contract.js";
import {
  absenceNote, chooseRequest, doubledReply, faultsFor, forKeeping, isNamed, isRedirect, isTestHost, judgeBroken, judgeHealthy, marksOf, nameRequest, normalise, sameFault, sentBy, showsFigure,
  TELEMETRY, twinOf, unsavedReply, withoutPart, wrongReply,
} from "./lib/flow-rules.js";

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
/** @type {string[]} */
const problems = [];
/** @param {string} label @param {unknown} actual @param {unknown} expected */
const same = (label, actual, expected) => {
  if (!isDeepStrictEqual(actual, expected)) problems.push(`${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
};

// ---- naming a request -----------------------------------------------------
const name = (method, path, type, body = null) => nameRequest({ method, url: `https://shop.test${path}`, type, body: body && JSON.stringify(body) });
same("ids are folded", name("PUT", "/api/orders/8f3a21c7", "fetch"), { key: "PUT /api/orders/:id", save: true, page: false });
same("an image is not app data", name("GET", "/logo", "image"), null);
same("a page load counts when it is named", name("GET", "/orders", "document"), { key: "GET /orders", save: false, page: true });
same("a form post is a save", name("POST", "/orders", "document"), { key: "POST /orders", save: true, page: true });
const ajax = { key: "POST /ajax.php", path: "/ajax.php?action=save&v=2" };
same("a query in the name has to match", ["POST /ajax.php", "POST /ajax.php?action=save", "POST /ajax.php?action=ping"].map((n) => isNamed(ajax, n)), [true, true, false]);
same("a mutation saves", name("POST", "/graphql", "fetch", { query: "mutation PlaceOrder { id }" }), { key: "POST /graphql PlaceOrder", save: true, page: false });
same("an operation is no id, whatever digits it has", normalise("POST /api/2024-01/graphql CreateOrderV2"), "POST /api/:id/graphql CreateOrderV2");
same("a query does not", name("POST", "/graphql", "fetch", { query: "query Orders { id }" }), { key: "POST /graphql Orders", save: false, page: false });
same("a persisted operation cannot be told", name("POST", "/graphql", "fetch", { operationName: "PlaceOrder" }), { key: "POST /graphql PlaceOrder", save: null, page: false });

same("a parameter is an id, however it is written", ["/o/:orderId", "/o/{id}", "/o/[id]", "/o/42"].map(normalise), Array(4).fill("/o/:id"));

// ---- where it is safe to write ---------------------------------------------
const trusted = (address) => isTestHost(address, ["staging.shop.com"]);
same("this machine", ["http://localhost:3000", "http://127.0.0.1", "http://[::1]:1", "http://api.localhost", "http://shop.test", "about:blank"].filter((a) => !trusted(a)), []);
same("anything else only when named", ["https://shop.com", "https://staging.shop.com", "http://localhost.evil.com", "http://127.evil.com", "http://10.1.2.3", "http://intranet"].filter(trusted), ["https://staging.shop.com"]);
same("trackers are cut off quietly", ["https://o1.ingest.sentry.io/api/1/envelope/", "https://shop.com/collect?v=1", "https://pay.shop.com/v1/charges", "https://shop.com/api/orders"].map((u) => TELEMETRY.test(u)), [true, true, false, false]);

// ---- reading a contract ----------------------------------------------------
const asked = (text) => Object.values(parseRequest(text) ?? {}).join(" | ");
same("a request, however it is dressed", ["`POST /api/orders`", "`PUT /api/orders/{id}` (once)", "GET https://shop.test/api/orders/7?open=1", "POST /graphql PlaceOrder (refused)", "POST /api/orders (with payment)", "none: it only sorts"].map(asked), [
  "POST /api/orders | ", "PUT /api/orders/:id | once", "GET /api/orders/:id?open=1 | ", "POST /graphql PlaceOrder | refused", "POST /api/orders | with payment", " | none",
]);
same("and what is none", ["the save", "POST api/orders", "POST /api/orders (twice)", "GET /api/orders (once)", "GET /api/orders (with payment)", "POST /api/orders (with)"].map(parseRequest), Array(6).fill(null));
const contract = (...scenarios) => ["# Order", "- **Who:** Ava", "- **Goal:** a mug", ...scenarios].join("\n");
const scenario = (title, request, lasts = "in the history") => `## ${title}\n- **Do:** order\n  two of them\n- **See:** 27.00\n- **Lasts:** ${lasts}\n- **Request:** ${request}\n- **Catches:** a loss`;
const complaints = (text) => parseContract(text).problems.map(({ line, message }) => `${line}: ${message}`);
const good = parseContract(contract(scenario("It is kept", "POST /o"), scenario("Only one", "POST /o (once)", "one row"), "## Not tested\nMail."));
same("a complete contract", [good.title, good.problems, good.warnings, good.scenarios.map((s) => s.title)], ["Order", [], [], ["It is kept", "Only one"]]);
same("a field runs on over the next line", good.scenarios[0].fields.Do, "order\ntwo of them");
same("only the happy path is worth a warning", parseContract(contract(scenario("It is kept", "POST /o"))).warnings.length, 1);
const advice = (backend, request = "POST /o") => parseContract(contract(`${scenario("It is paid", request)}${backend && `\n- **Backend:** ${backend}`}`, scenario("Only one", "POST /o (once)"))).warnings;
same("a backend test that nobody named", ["the provider holds $42.00", "the provider holds $42.00,\n  to be checked by a backend test", "None of the pages show the refund"].map((text) => advice(text).length), [1, 1, 1]);
same("one that is named, or not needed", ["$42.00 is settled. Checked by `api/payment.spec.ts`", "checked by https://ci.shop.test/payments", "none", "None: the page shows it all"].flatMap((text) => advice(text, "POST /o (with payment)")), []);
same("two saves in one ask for a decision", [advice("", "POST /o (with payment)"), advice("<what else>", "POST /o (with payment)"), advice("")].map((list) => list.length), [1, 1, 0]);
same("nothing to hold a test to", complaints("# Order").length, 3);
same("a save that lasts nowhere", complaints(contract(scenario("It is kept", "POST /o", "nothing"))).length, 1);
same("two of the same name", complaints(contract(scenario("Kept", "GET /o"), scenario("kept", "GET /o"))).length, 1);
same("comments keep the line numbers", complaints(contract("<!--", "-->", "## Kept")).every((c) => c.startsWith("6: ")), true);
same("the template is not a contract yet", parseContract(readFileSync(join(KIT, "templates", "flow-contract.md"), "utf8")).problems.length, 9);
const owner = (title) => scenarioOf(title, [{ title: "places an order" }, { title: "Places an order twice" }])?.title;
same("a test belongs to the longest title in its own", ["TC-1: places an  order @smoke", "places an order twice", "signs in"].map(owner), ["places an order", "Places an order twice", undefined]);

// ---- choosing the one that matters ----------------------------------------
/** @param {string} key @param {object} [changes] */
const request = (key, changes) => ({
  key, save: !key.startsWith("GET"), page: false, at: 10, nth: 0, foreign: false, path: key.split(" ")[1], body: null, handledBy: "app", status: 201, headers: {}, reply: "{}", ...changes,
});
const order = request("POST /api/orders");
const read = request("GET /api/orders");
const tracker = request("POST /collect", { foreign: true });
const choose = (requests, named = null) => chooseRequest(requests, named)?.key;
same("the last save of its own", choose([request("POST /api/cart"), order, read, request("POST /login"), tracker]), order.key);
same("a refused save before a read", choose([request("POST /api/orders", { status: 402 }), read]), order.key);
same("a read when nothing is saved", choose([read, tracker]), read.key);
same("the named one", choose([request("POST /api/cart"), order], "POST /api/cart"), "POST /api/cart");
same("what it sent counts back from there", sentBy([request("POST /api/cart"), read, order, tracker], order).map((r) => r.path), ["/api/orders", "/api/cart"]);
same("a 303 moves on, a 307 saves again", [303, 307].map((status) => isRedirect({ status, headers: { location: "/orders" } })), [true, false]);

// ---- a reply about a record that does not exist ---------------------------
const placed = (id, customer, quantity) => ({
  status: 201,
  headers: { location: `/orders/${id}`, "set-cookie": `session=${id}` },
  reply: JSON.stringify({ id, customer, quantity, total: 1798, at: `2026-12-23T10:00:${id - 1000}.000Z` }),
  sent: [{ path: "/api/orders", body: JSON.stringify({ customer, quantity }) }],
});
const fake = unsavedReply([placed(1041, "Ava 41", 2), placed(1042, "Ava 42", 3)], placed(0, "Ava 77", 5).sent);
const { id, ...rest } = JSON.parse(fake.body);
same("fixed parts stay, typed parts are this run's", rest, { customer: "Ava 77", quantity: 5, total: 1798, at: "2026-12-23T10:00:41.000Z" });
if ([1041, 1042].includes(id)) problems.push(`the record in an unsaved reply is a real one: ${id}`);
same("one invented id everywhere, and nobody else's session", fake.headers, { location: `/orders/${id}` });

const edited = (item) => ({ status: 200, headers: {}, reply: JSON.stringify({ id: item }), sent: [{ path: `/api/items/${item}`, body: "{}" }] });
same("an edit keeps the id of the record it edits", unsavedReply([edited(7), edited(8)], edited(12).sent).body, '{"id":12}');

const grown = (...ids) => ({ status: 200, headers: {}, reply: JSON.stringify({ ids, total: 1798 }), sent: [] });
same("a list that grew leaves the other numbers alone", JSON.parse(unsavedReply([grown(1, 2), grown(1, 2, 3)], []).body).total, 1798);

same("a read with other values, in the same shape", JSON.parse(wrongReply('{"__typename":"Order","id":7,"name":"mug","ref":"A-12","at":"2026-12-23","tags":["x1"],"ok":true}')), {
  __typename: "Order", id: 14, name: "gum", ref: "A-67", at: "2026-12-23", tags: ["x6", "x6"], ok: false,
});
same("a read with nothing in it to change", ["[]", "<ul></ul>", '{"at":"2026-12-23"}'].map(wrongReply), [null, null, null]);

const numbered = [placed(1041, "Ava 41", 2), placed(1042, "Ava 42", 3)];
same("a new record is known by what the app gave it", marksOf(numbered, placed(1050, "Ava 77", 5).reply, placed(0, "Ava 77", 5).sent), ["1050"]);
same("and shown twice in a list, once under another number", doubledReply('{"rows":[{"id":1049},{"id":1050,"total":9}]}', ["1050"]), '{"rows":[{"id":1049},{"id":1050,"total":9},{"id":7001050,"total":9}]}');
same("a list without it stays as it is", doubledReply('[{"id":1049}]', ["1050"]), null);

const without = (reply, marks = ["1050"]) => JSON.parse(withoutPart(JSON.stringify(reply), "payment", marks) ?? "null");
const [paid, mine] = [{ id: 1049, payment: { by: "card" } }, { id: 1050, payment: { by: "card" } }];
same("a payment that never landed, in a list", without({ rows: [paid, mine] }), { rows: [paid, { id: 1050, payment: null }] });
same("next to the order instead of in it", without({ order: { id: 1050 }, payment: "paid" }), { order: { id: 1050 }, payment: null });
same("deeper in it", without({ id: 1050, bill: { payment: true } }), { id: 1050, bill: { payment: false } });
same("as rows of its own", without({ orders: [{ id: 1050 }], payment: [{ order: 1049 }, { order: 1050 }] }), { orders: [{ id: 1050 }], payment: [{ order: 1049 }] });
same("as rows that do not say whose they are", without({ id: 1050, payment: [{ by: "card" }] }), { id: 1050, payment: [] });
same("any payment, when nothing tells the order apart", without([paid, mine], []), [{ id: 1049, payment: null }, { id: 1050, payment: null }]);
same("no payment to leave out", [{ rows: [paid] }, { id: 1050 }, { id: 1050, payment: null }, { orders: [{ id: 1050 }], payment: "all" }].map((reply) => without(reply)), [null, null, null, null]);

const misstated = (reply, part = "payment", marks = ["1050"]) => JSON.parse(withoutPart(JSON.stringify(reply), part, marks, { wrong: [], skipped: [] }) ?? "null");
same("a payment of another amount", misstated({ id: 1050, payment: { id: 77, by: "card", last4: "4242", amount: 42 } }), { id: 1050, payment: { id: 77, by: "card", last4: "4242", amount: 80142 } });
same("only in the row of that order", misstated([{ order: 1049, amount: 10 }, { order: 1050, amount: 42 }], "amount"), [{ order: 1049, amount: 10 }, { order: 1050, amount: 80142 }]);
same("also in rows under that name", misstated({ orders: [{ id: 1050 }], payment: [{ order: 1049, amount: 10 }, { order: 1050, amount: 42 }] }), { orders: [{ id: 1050 }], payment: [{ order: 1049, amount: 10 }, { order: 1050, amount: 80142 }] });
same("an amount written as text", ["42.00", "$1,234.50"].map((amount) => misstated({ id: 1050, amount }, "amount").amount), ["80142.00", "$8011,234.50"]);
same("no test can know an id", [misstated({ id: 1050, payment_id: 5512 }, "payment_id"), misstated({ id: 1050, payment: 5512 }, "payment", ["1050", "5512"]), misstated(mine)], [null, null, null]);
const left = { wrong: [], skipped: [] };
withoutPart(JSON.stringify({ id: 1050, payment: { id: 77, by: "card", amount: 4250 } }), "payment", ["1050", "4250"], left);
same("a number that differs per run is named instead", left, { wrong: [], skipped: ["amount"] });
same("a wrong figure, however the page writes it", [["$80,142.00", 80142], ["$80,142.50", 8014250], ["80\u202f142,00 €", "80142.00"], ["$42.00", 80142], ["8 orders", 8010]].map(([text, figure]) => showsFigure(text, [figure])), [true, true, true, false, false]);

// ---- healthy app ----------------------------------------------------------
/** @param {object} [changes] */
const run = (changes) => ({ status: "passed", ok: true, mustFail: false, checks: 1, checkFailed: false, lastCheck: "", error: "", failedAt: "", requests: [order], asserts: [], moves: [], repeat: 0, broke: true, ...changes });
const failed = { status: "failed", checkFailed: true };
const healthy = (label, runs, expected, key = null, mode = "", lasts) => {
  const outcome = judgeHealthy(structuredClone(runs), { key, mode, lasts });
  same(label, outcome.verdict ?? "break it", expected);
};
healthy("a passing test is worth breaking", [run(), run()], "break it");
healthy("skipped once", [run(), run({ status: "skipped" })], "unproven");
healthy("flaky", [run(), run({ ...failed, ok: false })], "rejected");
healthy("a mocked save", [run({ requests: [{ ...order, handledBy: "mock" }] }), run()], "rejected");
healthy("a mocked read nobody named", [run({ requests: [{ ...read, handledBy: "mock" }] }), run()], "unproven");
healthy("intercepted by the test", [run({ requests: [{ ...order, handledBy: "test" }] }), run()], "unproven");
healthy("no request", [run({ requests: [] }), run({ requests: [] })], "unproven");
healthy("the named one is never sent", [run(), run()], "unproven", "POST /api/refunds");
healthy("a reply read only once", [run(), run({ requests: [{ ...order, reply: null }] })], "unproven");
healthy("a refusal is no example of a save", [run(), run({ requests: [{ ...order, status: 409 }] })], "unproven");
const savedAgain = { ...order, nth: order.nth + 1 };
healthy("saved more often in one run than in the other", [run({ requests: [order, savedAgain] }), run()], "break it");
same("and then broken from the earliest last one on", (({ request: { nth, varies }, replies }) => [nth, varies, replies.length])(judgeHealthy([run({ requests: [{ ...order }, { ...savedAgain }] }), run()], { key: null })), [order.nth, true, 2]);
healthy("created once, updated the next time", [run(), run({ requests: [{ ...order, status: 200 }] })], "break it");
healthy("which does not matter for a calculation", [run(), run({ requests: [{ ...order, reply: null }] })], "break it", order.key, "read-only");
const refusal = request(order.key, { status: 402 });
const cutOff = request(order.key, { status: null, handledBy: "mock" });
healthy("a refusal, by the app", [run({ requests: [refusal] }), run()], "break it", order.key, "refused");
healthy("a refusal, by a mock", [run({ requests: [cutOff] }), run()], "break it", order.key, "refused");
healthy("a refusal that never comes", [run(), run()], "rejected", order.key, "refused");
healthy("never sent, as agreed", [run({ requests: [read] }), run({ requests: [] })], "unproven", order.key, "never sent");
healthy("sent after all", [run({ requests: [] }), run()], "rejected", order.key, "never sent");
healthy("no request needed", [run(), run()], "unproven", null, "none");
// With a contract, a test also has to do what the scenario says.
const looked = { moves: [5, 20], asserts: [{ at: "o.js:9", ended: 30 }] };
healthy("looks again after the save", [run(looked), run(looked)], "break it", order.key, "", true);
healthy("only looks at the message", [run({ moves: [5], asserts: looked.asserts }), run()], "rejected", order.key, "", true);
healthy("goes there, but checks nothing", [run({ moves: [20], asserts: [{ at: "o.js:9", ended: 15 }] }), run()], "rejected", order.key, "", true);
healthy("a refusal after which nothing lasts", [run({ requests: [refusal] }), run()], "break it", order.key, "refused", false);
healthy("no assertion at all", [run({ ...looked, checks: 0 }), run()], "rejected", order.key, "", true);
healthy("a refusal the contract did not expect", [run({ ...looked, requests: [refusal] }), run()], "rejected", order.key, "", true);
same("only what a contract settled beforehand", [[run(), "none"], [run({ status: "skipped" }), "none"]].map(([r, mode]) => Boolean(judgeHealthy([r, r], { key: null, mode, lasts: false }).settled)), [true, false]);
same("how each is broken", [[order], [order, "once"], [order, "with payment"], [read], [refusal], [cutOff]].map((r) => faultsFor(...r).join()), ["lose", "lose,twice", "lose,partial,misstated", "fail,wrong", "accept", "accept"]);
same("the hardest one, when there is one run for it", [[order], [order, "once"], [order, "with payment"], [read], [{ ...read, changeable: true }], [{ ...read, page: true }], [refusal]].map(([r, mode]) => faultsFor(r, mode, true).join()), ["lose", "twice", "misstated", "fail", "wrong", "fail", "accept"]);
same("a page the server writes has no values to change", faultsFor({ ...read, page: true }), ["fail"]);
healthy("a twin that fails on its check", [run({ ...failed, mustFail: true }), run({ ...failed, mustFail: true })], "accepted");
healthy("a twin that fails before it", [run({ ...failed, mustFail: true }), run({ ...failed, mustFail: true, checkFailed: false })], "unproven");
healthy("a twin that passes", [run({ mustFail: true, ok: false }), run({ mustFail: true, ok: false })], "rejected");

// ---- a lost save, imitated from a single run ---------------------------------
const single = {
  status: 201, headers: { location: "/orders/1050" }, sent: [{ path: "/api/orders", body: '{"name":"order-aa11","phone":5551234,"quantity":2}' }],
  reply: '{"id":1050,"ref":"ORD/2024-77/9","name":"order-aa11","phone":5551234,"quantity":2,"total":1050,"price":"42.00","message":"Order 1050 placed"}',
};
const lost = unsavedReply([single, twinOf(single)], [{ path: "/api/orders", body: '{"name":"order-bb22","phone":5559999,"quantity":2}' }]);
same("one run is enough to tell an id from an amount", [JSON.parse(lost.body), lost.headers.location], [
  { id: 7001050, ref: "ORD/7579-22/7000009", name: "order-bb22", phone: 5559999, quantity: 2, total: 1050, price: "42.00", message: "Order 7001050 placed" }, "/orders/7001050",
]);

const real = (id, shopId = 7) => ({ status: 201, headers: {}, sent: [], reply: JSON.stringify({ id, shopId, bon: id * 3 }) });
const faked = (...runs) => ({ kind: "lose", key: order.key, nth: 0, part: null, runs });
const guessed = (reply) => faked({ ...single, sent: [], headers: {}, reply }, twinOf({ ...single, sent: [], headers: {}, reply }));
same("a second real run shows whether the guess was right", [
  sameFault(guessed('{"id":1050,"name":"Mug"}'), faked({ ...real(1), reply: '{"id":1051,"name":"Mug"}' }, { ...real(1), reply: '{"id":1050,"name":"Mug"}' })),
  sameFault(guessed(real(1050).reply), faked(real(1051), real(1050))), // "bon" says nothing, and "shopId" is fixed
  sameFault(guessed('{"shopId":7}'), faked({ ...real(1), reply: '{"shopId":7}' }, { ...real(1), reply: '{"shopId":7}' })),
], [true, false, false]);
const restarted = [{ ...real(1), reply: '{"id":1050}' }, { ...real(1), reply: '{"id":1050}' }];
same("the same number after a restart is no fixed one", [[], [{ ...real(1), reply: '{"id":1051}' }]].map((others) => sameFault(guessed('{"id":1050}'), faked(...restarted), others)), [false, true]);
const signIn = forKeeping({ requests: [{ key: "POST /api/login", body: "secret", reply: "secret" }, { key: order.key, body: "mug", reply: "ok", headers: { "set-cookie": "secret", location: "/" } }] });
same("no secret is kept on disk", [JSON.stringify(signIn).includes("secret"), signIn.requests[1].body, signIn.requests[1].headers], [false, "mug", { location: "/" }]);

// ---- broken app: one repeat per fault, in the order of faultsFor(), and then a healthy one ----------
const broken = (label, faults, expected, target = order, key = null, mode = "", intact = {}) => {
  const { verdict, note } = judgeBroken(target, [...faults, { broke: false, ...intact }].map((changes, repeat) => run({ ...changes, repeat })), { key, mode });
  same(label, note ? `${verdict}, noted` : verdict, expected);
};
broken("red when the save is lost", [failed], "accepted");
const later = { ...order, later: ["o.js:9"] };
broken("red before it looked again", [{ ...failed, failedAt: "s.js:3" }], "accepted, noted", later);
broken("red where it looked again", [{ ...failed, ...looked }], "accepted", later);
broken("red with nothing broken as well", [failed], "rejected", order, null, "", failed);
broken("too early to send anything, broken or not", [{ ...failed, broke: false }], "rejected", order, null, "", failed);
broken("skipped when nothing was broken", [failed], "unproven", order, null, "", { status: "skipped" });
broken("red, whichever save it was", [failed], "accepted, noted", { ...order, varies: true });
broken("green, whichever save it was", [{}], "unproven", { ...order, varies: true });
broken("green when the save is lost", [{}], "rejected");
broken("never sent again", [{ ...failed, broke: false }], "unproven");
broken("cut short is not red", [{ status: "interrupted" }], "unproven");
broken("stopped by the verifier while it waited", [{ ...failed, status: "timedOut", limited: true }], "accepted, noted");
broken("out of time by its own limit", [{ ...failed, status: "timedOut", limited: false }], "accepted");
broken("silence about a tracker", [{}], "unproven", tracker);
broken("silence about a read", [{}, {}], "unproven", read);
broken("silence about a read that was named", [{}, {}], "rejected", read, read.key);
broken("a read that only its values give away", [failed, {}], "rejected", read, read.key);
broken("a read that is not JSON", [failed, { broke: false }], "accepted", read, read.key);
broken("blind to a second order", [failed, {}], "rejected", order, order.key, "once");
broken("the app may have seen it was the same order", [failed, { doubt: "Same answer." }], "unproven", order, order.key, "once");
broken("the app refuses a second order itself", [failed, { broke: false, turnedAway: true }], "accepted, noted", order, order.key, "once");
broken("notices a second order", [failed, failed], "accepted", order, order.key, "once");
const half = { ...failed, part: "payment", marks: ["1050"] };
broken("blind to a missing payment", [failed, { ...half, status: "passed" }, failed], "rejected", order, order.key, "with payment");
broken("notices a missing payment, and a wrong one", [failed, half, failed], "accepted", order, order.key, "with payment");
broken("blind to a wrong amount on the page", [failed, half, { shown: true }], "rejected", order, order.key, "with payment");
broken("a wrong amount that no page showed", [failed, half, {}], "accepted, noted", order, order.key, "with payment");
broken("an amount that may be an id", [failed, half, { broke: false, figures: { wrong: [], skipped: ["amount"] } }], "accepted, noted", order, order.key, "with payment");
broken("a payment without an amount", [failed, half, { broke: false }], "accepted", order, order.key, "with payment");
broken("but any order's would do", [failed, { ...half, marks: [] }, failed], "accepted, noted", order, order.key, "with payment");
broken("no payment was ever fetched", [failed, { broke: false }, { broke: false }], "unproven", order, order.key, "with payment");
broken("a refusal nobody misses", [{}], "rejected", refusal, order.key, "refused");
broken("a refusal that is missed", [failed], "accepted", refusal, order.key, "refused");
broken("a refusal that cannot be lifted", [{ broke: false }], "unproven", refusal, order.key, "refused");
broken("silence about a save the app refused anyway", [{}], "unproven", refusal);
const redirected = request("POST /orders", { status: 303, headers: { location: "/orders" } });
broken("no further than the server's own message", [failed], "accepted, noted", redirected);
broken("past it, to the record", [{ ...failed, asserts: [{ at: "s.js:3", ended: 20 }, { at: "s.js:4", ended: 30 }] }], "accepted", redirected);
// One fault, the hardest, and a healthy run after it.
const quickly = (label, changes, expected, target = order, mode = "") => {
  const { verdict, note } = judgeBroken(target, [run({ ...changes }), run({ repeat: 1, broke: false })], { key: target.key, mode }, true);
  same(`quickly: ${label}`, note ? `${verdict}, noted` : verdict, expected);
};
quickly("a lost save that is noticed", failed, "accepted");
quickly("a lost save that is not", {}, "rejected");
quickly("red before anything was broken", { ...failed, broke: false }, "unproven");
quickly("notices a second order", failed, "accepted", order, "once");
quickly("the app refuses a second order, and no list shows it", { broke: false, turnedAway: true }, "unproven", order, "once");
const figures = { wrong: [80142], skipped: [] };
quickly("notices a wrong amount", { ...half, figures }, "accepted", order, "with payment");
quickly("blind to a wrong amount", { ...half, status: "passed", figures, shown: true }, "rejected", order, "with payment");
quickly("a wrong amount that no page showed", { ...half, status: "passed", figures }, "unproven", order, "with payment");
quickly("no amount, so the payment was left out", { ...half, status: "passed", figures: { wrong: [], skipped: [] } }, "rejected", order, "with payment");
quickly("no payment was ever fetched", { broke: false }, "unproven", order, "with payment");
quickly("blind to other names", {}, "rejected", { ...read, changeable: true });
quickly("a read with nothing in it to change", failed, "accepted, noted", read);

const absent = run({ lastCheck: 'Expect "not toBeVisible"' });
same("absence is noted, unless a broken read showed that something had to be there", [absenceNote(absent, order) !== "", absenceNote(absent, read), absenceNote(run({ lastCheck: 'Expect "toBeVisible"' }), order)], [true, "", ""]);

// ---- end to end, on a borrowed Playwright ---------------------------------
const project = process.argv[2];
/** Runs one of the two specs in examples/flow. @param {string[]} args @param {string} spec @param {number} extra scenarios without a test */
async function endToEnd(args, spec, extra, repeat) {
  const root = mkdtempSync(join(tmpdir(), "playwright-dialect-verify-"));
  try {
    const playwright = dirname(createRequire(join(resolve(project), "package.json")).resolve("@playwright/test/package.json"));
    cpSync(join(KIT, "examples", "flow"), root, { recursive: true });
    writeFileSync(join(root, "package.json"), '{ "type": "module" }\n');
    mkdirSync(join(root, "node_modules")); // of its own, because that is where healthy runs are kept
    symlinkSync(join(playwright, ".."), join(root, "node_modules", "@playwright"), "junction");
    const port = await new Promise((done) => {
      const server = createServer().listen(0, () => {
        const { port: free } = server.address();
        server.close(() => done(free));
      });
    });
    const verify = spawn(process.execPath, [join(KIT, "checks", "verify-flow.js"), ...args, `--repeat=${repeat}`, "--json"], { cwd: root, env: { ...process.env, PORT: String(port) } });
    let [stdout, stderr] = ["", ""];
    verify.stdout.on("data", (chunk) => (stdout += chunk));
    verify.stderr.on("data", (chunk) => (stderr += chunk));
    await new Promise((done) => verify.on("close", done));
    const { results } = JSON.parse(stdout || `{ "results": [] }`);
    const planted = readFileSync(join(root, "spec", spec), "utf8").match(/\b(accepted|rejected|unproven): /g).length + extra;
    if (results.length !== planted) problems.push(`${spec}: judged ${results.length} of ${planted} tests. ${stderr.trim()}`);
    for (const { title, verdict, reason } of results) if (verdict !== "missing" && !title.includes(`${verdict}: `)) problems.push(`${spec}: "${title}" came out ${verdict}. ${reason}`);
    if (results.filter((r) => r.verdict === "missing").length !== extra) problems.push(`${spec}: expected ${extra} scenario(s) to be reported as missing.`);
  } catch (error) {
    problems.push(`${spec}: ${error.message.split("\n")[0]}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
/** An app on this machine that has its saves end up at an address nobody vouched for. None may arrive. */
async function guardsLiveSystems() {
  const root = mkdtempSync(join(tmpdir(), "playwright-dialect-guard-"));
  let arrived = 0;
  let stopsSockets = true;
  // 0.0.0.0 leads to this machine, but it is no name that the verifier trusts.
  const live = createHttpServer((_, reply) => reply.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(String(++arrived)));
  // Before 1.48, Playwright could only tell that a socket had been opened.
  live.on("upgrade", (_, socket) => { if (stopsSockets) arrived += 1; socket.destroy(); });
  const orders = () => `http://0.0.0.0:${live.address().port}/orders`;
  const app = createHttpServer((request, reply) => {
    if (request.url === "/chain") return reply.writeHead(308, { location: "/moved" }).end();
    if (request.url === "/worker.js") return reply.writeHead(200, { "content-type": "text/javascript" }).end(`onactivate = (e) => e.waitUntil(clients.claim()); onmessage = (e) => e.waitUntil(fetch("${orders()}", { method: "POST", mode: "no-cors", body: "x" }).then(() => e.source.postMessage("done"), () => e.source.postMessage("failed")));`);
    if (request.url === "/moved") return reply.writeHead(307, { location: orders() }).end();
    reply.writeHead(200, { "content-type": "text/html" }).end(`<button onclick="fetch('/moved', { method: 'POST', body: 'x' }).then(() => (document.title = 'Saved'))">Go</button>`);
  });
  try {
    for (const server of [live, app]) await new Promise((done) => server.listen(0, server === live ? "0.0.0.0" : "127.0.0.1", () => done(null)));
    const playwright = dirname(createRequire(join(resolve(project), "package.json")).resolve("@playwright/test/package.json"));
    const [major, minor] = JSON.parse(readFileSync(join(playwright, "package.json"), "utf8")).version.split(".").map(Number);
    stopsSockets = major > 1 || minor >= 48;
    symlinkSync(join(playwright, "..", ".."), join(root, "node_modules"), "junction");
    writeFileSync(join(root, "package.json"), '{ "type": "module" }\n');
    writeFileSync(join(root, "playwright.config.js"), `export default { use: { baseURL: "http://127.0.0.1:${app.address().port}" } };\n`);
    const steps = 'await page.goto("http://127.0.0.1:PORT/"); await page.getByRole("button").click(); await expect(page).toHaveTitle("Saved", { timeout: 1000 });'.replace("PORT", String(app.address().port));
    writeFileSync(join(root, "moved.spec.js"), `import { chromium, expect, test } from "@playwright/test";
test("a redirect", async ({ page }) => { ${steps} });
test("a chain of redirects", async ({ page }) => { await page.goto("/"); await page.evaluate(() => fetch("/chain", { method: "POST", body: "x" }).catch(() => {})); await expect(page.getByRole("button")).toBeVisible(); });
test("a call by the test", async ({ page, request }) => { await page.goto("/"); await request.post("${orders()}", { data: "x" }); await expect(page.getByRole("button")).toBeVisible(); });
test("a call by the page object", async ({ page }) => { await page.goto("/"); await page.request.post("${orders()}", { data: "x" }); await expect(page.getByRole("button")).toBeVisible(); });
test("a socket", async ({ page }) => { await page.goto("/"); await page.evaluate((url) => new Promise((done) => { const socket = new WebSocket(url); socket.onclose = socket.onerror = () => done(null); }), "${orders().replace("http", "ws")}"); await expect(page.getByRole("button")).toBeVisible(); });
test("a service worker", async ({ page }) => { await page.goto("/"); await page.evaluate(async () => { await navigator.serviceWorker.register("/worker.js"); const { active } = await navigator.serviceWorker.ready; await new Promise((done) => { navigator.serviceWorker.onmessage = done; active.postMessage("go"); }); }); await expect(page.getByRole("button")).toBeVisible(); });
test("a browser with a profile", async () => { const context = await chromium.launchPersistentContext(""); const [page] = context.pages(); try { ${steps} } finally { await context.close(); } });
`);
    await Promise.all(["a redirect", "a chain of redirects", "a call by the test", "a call by the page object", "a socket", "a service worker", "a browser with a profile"].map(async (title) => {
      const verify = spawn(process.execPath, [join(KIT, "checks", "verify-flow.js"), "moved.spec.js", "--grep", `${title}$`, "--repeat=2"], { cwd: root });
      let said = "";
      for (const stream of [verify.stdout, verify.stderr]) stream.on("data", (chunk) => (said += chunk));
      const status = await new Promise((done) => verify.on("close", done));
      if (status !== 2 || !said.includes("save to 0.0.0.0")) problems.push(`${title} to a live system: expected a stop that names it, got exit ${status}. ${said.trim().slice(0, 300)}`);
    }));
    if (arrived > 0) problems.push(`${arrived} save(s) reached a system that nobody called a test environment.`);
  } catch (error) {
    problems.push(`live systems: ${error.message.split("\n")[0]}`);
  } finally {
    for (const server of [live, app]) server.close();
    rmSync(root, { recursive: true, force: true });
  }
}
if (project) {
  await Promise.all([
    guardsLiveSystems(),
    ...[1, 2].flatMap((repeat) => [
      endToEnd(["spec/placeOrder.spec.js"], "placeOrder.spec.js", 0, repeat),
      endToEnd(["--contract", "playwright-flows"], "contract.spec.js", 1, repeat), // one scenario has no test, on purpose
    ]),
  ]);
}

if (problems.length === 0) {
  console.log(`check-verify: ok (${project ? "decisions, and examples/flow in a real browser" : "decisions; pass a project that has Playwright to run examples/flow as well"})`);
  process.exit(0);
}
console.error(`check-verify: ${problems.length} problem(s)\n`);
for (const problem of problems) console.error(`  ${problem}`);
process.exit(1);
