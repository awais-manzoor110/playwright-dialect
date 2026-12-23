// The tests for playwright-flows/placeOrder.md. As in placeOrder.spec.js, every title starts with the
// verdict it has to get, here with the contract in hand. The last scenario has no test, on purpose.
import { randomUUID } from "node:crypto";
import { test } from "../fixtures/base-test.js";

test.describe("Keep the promises", () => {
  test("accepted: the order is kept", async ({ ordersPage }) => {
    const name = `order-${randomUUID()}`;
    await ordersPage.open();
    await ordersPage.placeOrder(name);
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectOrderListed(name);
  });

  test("accepted: a double click places one order", async ({ ordersPage }) => {
    const name = `order-${randomUUID()}`;
    await ordersPage.open();
    await ordersPage.doubleClickOrder(name);
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectOrderListedOnce(name);
  });

  test("rejected: a double click is harmless", async ({ ordersPage }) => {
    const name = `order-${randomUUID()}`;
    await ordersPage.open();
    await ordersPage.doubleClickOrder(name);
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectListToMention(name);
  });

  test("accepted: the payment is kept with the order", async ({ ordersPage }) => {
    const name = `order-${randomUUID()}`;
    await ordersPage.open();
    await ordersPage.placeOrder(name);
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectOrderPaid(name, "$42.00");
  });

  test("rejected: the amount is taken for granted", async ({ ordersPage }) => {
    const name = `order-${randomUUID()}`;
    await ordersPage.open();
    await ordersPage.placeOrder(name);
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectSomePayment(name);
  });

  test("rejected: the payment is taken for granted", async ({ ordersPage }) => {
    const name = `order-${randomUUID()}`;
    await ordersPage.open();
    await ordersPage.placeOrder(name);
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectOrderListed(name);
  });

  test("accepted: a declined card is named as the reason", async ({ ordersPage }) => {
    await ordersPage.open();
    const [paid, unpaid] = [`order-${randomUUID()}`, `unpaid-${randomUUID()}`];
    await ordersPage.placeOrder(paid);
    await ordersPage.expectOrderPlaced();
    await ordersPage.placeOrder(unpaid);
    await ordersPage.expectMessage("Card declined");
    await ordersPage.open();
    await ordersPage.expectOrderListed(paid); // the list is there, so what is missing from it is really missing
    await ordersPage.expectOrderNotListed(unpaid);
  });

  test("rejected: a declined card is not looked up", async ({ ordersPage }) => {
    await ordersPage.open();
    await ordersPage.placeOrder(`unpaid-${randomUUID()}`);
    await ordersPage.expectMessage("Card declined");
  });

  test("rejected: a declined card leaves a message", async ({ ordersPage }) => {
    await ordersPage.open();
    await ordersPage.placeOrder(`unpaid-${randomUUID()}`);
    await ordersPage.expectSomeMessage();
  });

  test("accepted: an outage is reported", async ({ ordersPage }) => {
    await ordersPage.mockOutage();
    await ordersPage.open();
    await ordersPage.placeOrder(`order-${randomUUID()}`);
    await ordersPage.expectMessage("Something went wrong");
  });

  test("unproven: an order without a name is not sent", async ({ ordersPage }) => {
    await ordersPage.open();
    await ordersPage.placeOrder("");
    await ordersPage.expectMessage("Give it a name first");
  });

  test("accepted: the list shows the names", async ({ ordersPage }) => {
    const name = `order-${randomUUID()}`;
    await ordersPage.open();
    await ordersPage.placeOrder(name);
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectOrderListed(name);
  });

  test("rejected: the list is filled", async ({ ordersPage }) => {
    await ordersPage.open();
    await ordersPage.placeOrder(`order-${randomUUID()}`);
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectSomethingListed();
  });
});
