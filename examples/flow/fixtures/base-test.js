import { test as base } from "@playwright/test";
import OrdersPage from "../pageObjects/ordersPage.js";

/** @type {ReturnType<typeof base.extend<{ ordersPage: OrdersPage }>>} */
export const test = base.extend({
  ordersPage: async ({ page }, use) => {
    await use(new OrdersPage(page));
  },
});
