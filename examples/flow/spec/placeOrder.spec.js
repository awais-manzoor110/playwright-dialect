// Every title starts with the verdict verify-flow.js has to reach. check-verify.js holds it to
// that, given a project whose Playwright it can borrow.
import { randomUUID } from "node:crypto";
import { test } from "../fixtures/base-test.js";

test.describe("Place an order", () => {
  test("rejected: nothing is checked", async ({ ordersPage }) => {
    await ordersPage.open();
    await ordersPage.placeOrder(`order-${randomUUID()}`);
  });

  test("rejected: only the message is checked", async ({ ordersPage }) => {
    await ordersPage.open();
    await ordersPage.placeOrder(`order-${randomUUID()}`);
    await ordersPage.expectOrderPlaced();
  });

  test("rejected: the save is mocked", async ({ ordersPage }) => {
    await ordersPage.open();
    await ordersPage.mockOrders();
    await ordersPage.placeOrder(`order-${randomUUID()}`);
    await ordersPage.expectOrderPlaced();
  });

  test("unproven: the test passes the save along itself", async ({ ordersPage }) => {
    await ordersPage.passOrdersAlong();
    await ordersPage.open();
    await ordersPage.placeOrder(`order-${randomUUID()}`);
    await ordersPage.expectOrderPlaced();
  });

  test("accepted: the order is still there after a reload", async ({ ordersPage }) => {
    const name = `order-${randomUUID()}`;
    await ordersPage.open();
    await ordersPage.placeOrder(name);
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectOrderListed(name);
  });

  test("accepted: the app saves more often in one run than in the other", async ({ ordersPage }, { repeatEachIndex }) => {
    const name = `order-${randomUUID()}`;
    await ordersPage.open();
    await ordersPage.placeOrderAfterOthers(name, 1 - (repeatEachIndex % 2));
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectOrderListed(name);
  });

  test.fail("accepted: a check for absence that is able to fail", async ({ ordersPage }) => {
    const name = `order-${randomUUID()}`;
    await ordersPage.open();
    await ordersPage.placeOrder(name);
    await ordersPage.expectOrderPlaced();
    await ordersPage.open();
    await ordersPage.expectOrderListed(name);
    await ordersPage.expectOrderNotListed(name);
  });
});
