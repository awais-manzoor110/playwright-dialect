// Known-good fixture for the invariants in skills/playwright-authoring/SKILL.md:
// stable unique attributes, rows keyed on `todo.id` and never index, three method kinds,
// no locator-returning methods, no boolean-flag parameters, no hard waits.
import { expect } from "@playwright/test";

export default class TodoListPage {
  /** @param {import("@playwright/test").Page} page */
  constructor(page) {
    this.page = page;
  }

  // ---- internal locator helpers --------------------------------------------
  // Private, so one selector is written once and shared by every method below. Locator
  // helpers are only a problem when a spec can reach them — hence `#`.

  /**
   * Every row, in document order, matched on the static prefix the id scheme guarantees —
   * attribute-based (invariant 1) and free of any per-row identity, so it can be indexed.
   */
  #allRows() {
    return this.page.locator('#todo-list [id^="todo-list-row-"]');
  }

  /** @param {string} todoId */
  #detailPanel(todoId) {
    return this.page.locator(`#todo-detail-${todoId}`);
  }

  // ---- actions -------------------------------------------------------------

  /** @param {string} text */
  async addTodo(text) {
    await this.page.locator("#todo-new-input").fill(text);
    await this.page.locator("#todo-new-submit-button").click();
  }

  /** @param {string} todoId */
  async toggleTodoComplete(todoId) {
    // Keyed on the todo's own id, never its row position (invariant 2): completing an item
    // can reorder or filter the list, silently retargeting an index-based locator.
    await this.page.locator(`#todo-list-checkbox-${todoId}`).click();
  }

  /**
   * Positional BY INTENT — for a test about ordering, not about a particular todo. Position
   * lives here, in the query, instead of being interpolated into the app's id attribute where
   * it would make every other test positional too. See references/locators.md.
   * @param {number} position 1-based, as a reader would count rows
   */
  async clickTodoByPosition(position) {
    await this.#allRows().nth(position - 1).click();
  }

  /**
   * Conditional-retry: this button toggles, so a swallowed click must not be blindly re-sent.
   * See references/page-objects.md.
   * @param {string} todoId
   * @param {"shown" | "hidden"} state
   */
  async switchDetail(todoId, state) {
    const panel = this.#detailPanel(todoId);
    const visible = state === "shown";
    await expect(async () => {
      if ((await panel.isVisible()) !== visible) await this.page.locator(`#todo-detail-toggle-${todoId}`).click();
      await expect(panel).toBeVisible({ visible, timeout: 3_000 });
    }).toPass({ timeout: 10_000 });
  }

  // ---- query ---------------------------------------------------------------

  /** @param {string} todoId @returns {Promise<string | null>} */
  async getTodoText(todoId) {
    return this.page.locator(`#todo-list-text-${todoId}`).textContent();
  }

  /** @returns {Promise<string[]>} the visible todo texts, top to bottom */
  async getTodoOrder() {
    return this.#allRows().allTextContents();
  }

  /** @returns {Promise<number>} */
  async getRemainingCount() {
    const text = await this.page.locator("#todo-remaining-count").textContent();
    return Number(text?.trim() ?? 0);
  }

  // ---- assertions ----------------------------------------------------------

  /** @param {string} todoId @param {"shown" | "hidden"} state */
  async expectDetail(todoId, state) {
    await expect(this.#detailPanel(todoId)).toBeVisible({ visible: state === "shown" });
  }

  /** @param {string[]} expectedTexts top to bottom */
  async expectTodoOrder(expectedTexts) {
    await expect(this.#allRows()).toHaveText(expectedTexts);
  }

  /** @param {number} expectedCount */
  async expectRemainingCount(expectedCount) {
    await expect(this.page.locator("#todo-remaining-count")).toHaveText(String(expectedCount));
  }
}
