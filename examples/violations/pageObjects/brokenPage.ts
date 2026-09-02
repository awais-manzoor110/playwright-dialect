// KNOWN-BAD fixture — see ../spec/broken.spec.ts. TypeScript, so this also exercises the
// `private` modifier as an internal marker alongside `#` and `_`.
import { Locator, Page, expect } from "@playwright/test";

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

  getSaveButton(): Locator {
    return this.page.locator("#todo-save-button");                               // expect: no-public-locator-return
  }

  /** @private shared internal helper — DRY, unreachable from a spec */
  detailPanel(todoId: string): Locator {
    return this.page.locator(`#todo-detail-${todoId}`);                          // expect: none
  }

  private saveButton(): Locator {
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

  async openDetail(open: boolean): Promise<void> {
    await this.page.locator("xpath=//div[@id='detail']").click();                // expect: no-xpath
    if (open) await expect(this.page.locator("#detail")).toBeVisible();
    void this.#closeButton();
    void this.saveButton();
    void this.detailPanel("x");
  }

  async clickRowByLabel(label: string): Promise<void> {
    await this.page.locator(`[pwid="todo-row-${label}"]`).click();               // expect: none
  }
}
