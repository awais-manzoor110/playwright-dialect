// The app behind this fixture: one page that places orders and lists them, kept in memory.
import { createServer } from "node:http";

const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>Orders</title>
<input id="order-name">
<button id="order-submit">Order</button>
<p id="order-message"></p>
<ul id="order-list"></ul>
<script>
  const byId = (id) => document.getElementById(id);
  const say = (text) => { byId("order-message").textContent = text; };
  byId("order-submit").onclick = async () => {
    const name = byId("order-name").value;
    if (!name) return say("Give it a name first");
    byId("order-submit").disabled = true; // a double click is one order
    const reply = await fetch("/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    byId("order-submit").disabled = false;
    if (reply.ok) return say("Order " + (await reply.json()).id + " placed");
    say(reply.status === 402 ? (await reply.json()).error : "Something went wrong");
  };
  fetch("/api/orders").then((reply) => reply.json()).then((orders) => {
    for (const { name, payment } of orders) byId("order-list").append(Object.assign(document.createElement("li"), { id: name, textContent: name + (payment ? " paid $" + payment.amount.toFixed(2) : " not paid") }));
  });
</script>`;

const orders = [];

createServer(async (request, response) => {
  const send = (status, type, body) => response.writeHead(status, { "content-type": type }).end(body);
  if (request.url !== "/api/orders") return send(200, "text/html", PAGE);
  if (request.method === "GET") return send(200, "application/json", JSON.stringify(orders));
  let body = "";
  for await (const chunk of request) body += chunk;
  const { name } = JSON.parse(body);
  if (name.startsWith("unpaid-")) return send(402, "application/json", '{"error":"Card declined"}');
  orders.push({ id: 1_000 + orders.length, name, payment: { method: "card", amount: 42 } });
  return send(201, "application/json", JSON.stringify(orders.at(-1)));
}).listen(process.env.PORT, "localhost");
