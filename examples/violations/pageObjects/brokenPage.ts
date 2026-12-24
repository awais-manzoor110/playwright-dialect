// KNOWN-BAD fixture — see ../spec/broken.spec.ts. TypeScript, so this also exercises the
// `private` modifier as an internal marker alongside `#` and `_`.
import { Locator, Page, expect } from "@playwright/test";

/** An expect under another name, for the spec to import. */
export const soft = expect.configure({ soft: true });

export default class BrokenPage {
  constructor(public readonly page: Page) {}

  get rows(): Locator {
    return this.page.locator('[id^="todo-list-row-"]');                          // expect: no-public-locator-return
  }

  async clickRow(index: number): Promise<void> {
    await this.page.locator(`#todo-list-row-${index}`).click();                  // expect: no-positional-ids
  }

  async clickAllowedThumbnail(index: number): Promise<void> {
    // index ok: unlabelled decorative thumbnails carry no id of their own
    await this.page.locator(`#gallery-thumb-${index}`).click();                  // expect: none
  }

  getBasketButton(): Locator {
    return this.page.locator("#todo-save-button");                               // expect: no-public-locator-return
  }

  /** @private shared internal helper — DRY, unreachable from a spec */
  detailPanel(todoId: string): Locator {
    return this.page.locator(`#todo-detail-${todoId}`);                          // expect: none
  }

  private basketButton(): Locator {
    return this.page.locator("#todo-save-button");                               // expect: none
  }

  #closeButton(): Locator {
    return this.page.locator("#todo-detail-close");                              // expect: none
  }

  async getRowText(todoId: string): Promise<string | null> {
    return this.page.locator(`#todo-list-text-${todoId}`).textContent();         // expect: none
  }

  async settle(): Promise<void> {
    await this.page.waitForTimeout(1000);                                        // expect: no-hard-wait
  }

  async revealDetail(open: boolean): Promise<void> {
    await this.page.locator("xpath=//div[@id='detail']").click();                // expect: no-xpath
    if (open) await expect(this.page.locator("#detail")).toBeVisible();
    void this.#closeButton();
    void this.basketButton();
    void this.detailPanel("x");
  }

  async clickRowByLabel(label: string): Promise<void> {
    await this.page.locator(`[pwid="todo-row-${label}"]`).click();               // expect: none
  }

  async save(): Promise<void> {
    this.page.locator("#todo-save-button").click();                              // expect: no-missing-await
    await this.page.locator("#todo-save-button").click({ force: true });         // expect: no-forced-action
    await this.page.locator("#todo-save-button").evaluate((button: HTMLElement) => button.click()); // expect: no-forced-action
    await this.page.waitForLoadState("networkidle");                             // expect: no-hard-wait
    await new Promise((resolve) => setTimeout(resolve, 500));                    // expect: no-hard-wait
    await this.page.waitForLoadState("domcontentloaded");                        // expect: none
  }

  async openWithoutServer(): Promise<void> {
    await this.page.route("**/api/todos", (route) => route.fulfill({ json: [] })); // expect: no-mocked-response
    await this.page.route("**/analytics/**", (route) => route.abort());          // expect: none
    await this.page.route("**/api/slow", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500));                  // expect: none
      await route.continue();
    });
    await new Promise((resolve) => setTimeout(resolve, 500));                    // expect: no-hard-wait
    await this.page.route("**/ads/**", (route) => route.abort());                // expect: none
  }

  async clickWhateverLooksRight(): Promise<void> {
    await this.page.locator(".btn.btn-primary").click();                         // expect: no-brittle-locator
    await this.page.getByText("Save").click();                                   // expect: no-brittle-locator
    await this.page.locator("#todo-list > li:nth-child(2)").click();             // expect: no-positional-locator
    await this.page.locator("#todo-dialog .p-dialog-close").click();             // expect: none
    await this.page.getByRole("button", { name: "Save" }).click();               // expect: none
  }

  async expectDetailShown(): Promise<boolean> {                                // expect: no-hollow-assertion
    return this.page.locator("#todo-detail").isVisible();                        // expect: none
  }

  async expectSaved(): Promise<void> {
    expect(this.page.locator("#todo-saved")).toBeVisible();                      // expect: no-missing-await
    expect(await this.page.locator("#todo-count").textContent()).toBe("1");      // expect: no-one-shot-assertion
    await expect(this.page.locator("#todo-saved")).toBeVisible().catch(() => {}); // expect: no-swallowed-failure
    await expect(this.page.getByText("Saved")).toBeVisible();                    // expect: none
  }

  async dropMenu(): Promise<void> {
    await expect(async () => {                                                   // expect: none
      await this.page.locator("#todo-menu").click();
      expect(await this.page.locator("#todo-menu-items").count()).toBeGreaterThan(0); // expect: none
    }).toPass();
  }
}
