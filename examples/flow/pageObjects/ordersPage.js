import { expect } from "@playwright/test";

export default class OrdersPage {
  /** @param {import("@playwright/test").Page} page */
  constructor(page) {
    this.page = page;
  }

  // ---- actions -------------------------------------------------------------

  async open() {
    await this.page.goto("/");
  }

  /** @param {string} name */
  async placeOrder(name) {
    await this.page.locator("#order-name").fill(name);
    await this.page.locator("#order-submit").click();
  }

  /** @param {string} name */
  async doubleClickOrder(name) {
    await this.page.locator("#order-name").fill(name);
    await this.page.locator("#order-submit").dblclick();
  }

  /** Other orders go first, as in an app that saves by itself. @param {string} name @param {number} others */
  async placeOrderAfterOthers(name, others) {
    for (let i = 0; i < others; i += 1) {
      await this.placeOrder(`${name}-${i}`);
      await this.expectOrderPlaced();
    }
    await this.placeOrder(name);
  }

  /** The app is fine, but the page is told it is not. */
  async mockOutage() {
    await this.page.route("**/api/orders", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500 }) : route.continue()));
  }

  /** The save is answered by the test, so the app never sees it. */
  async mockOrders() {
    await this.page.route("**/api/orders", (route) => route.fulfill({ status: 201, json: { id: 1 } }));
  }

  /** The save still reaches the app, but through the test's own hands. */
  async passOrdersAlong() {
    await this.page.route("**/api/orders", (route) => route.continue());
  }

  // ---- assertions ----------------------------------------------------------

  async expectOrderPlaced() {
    await expect(this.page.locator("#order-message")).toHaveText(/^Order \d+ placed$/);
  }

  /** @param {string} name */
  async expectOrderListed(name) {
    await expect(this.page.locator(`#${name}`)).toBeVisible();
  }

  /** @param {string} name */
  async expectOrderListedOnce(name) {
    await expect(this.page.locator(`#order-list [id="${name}"]`)).toHaveCount(1);
  }

  /** @param {string} name @param {string} amount */
  async expectOrderPaid(name, amount) {
    await expect(this.page.locator(`#${name}`)).toHaveText(`${name} paid ${amount}`);
  }

  /** True as well for another amount. @param {string} name */
  async expectSomePayment(name) {
    await expect(this.page.locator(`#${name}`)).toContainText(`${name} paid`);
  }

  /** True as well when it is there twice. @param {string} name */
  async expectListToMention(name) {
    await expect(this.page.locator("#order-list")).toContainText(name);
  }

  async expectSomethingListed() {
    await expect(this.page.locator("#order-list")).not.toBeEmpty();
  }

  /** @param {string} message */
  async expectMessage(message) {
    await expect(this.page.locator("#order-message")).toHaveText(message);
  }

  async expectSomeMessage() {
    await expect(this.page.locator("#order-message")).not.toBeEmpty();
  }

  /** @param {string} name */
  async expectOrderNotListed(name) {
    await expect(this.page.locator(`#${name}`)).toBeHidden();
  }
}
