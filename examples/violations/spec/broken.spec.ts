// KNOWN-BAD fixture, in TypeScript so the fixtures cover both languages.
//
// `npm run check:violations` asserts that every `// expect:` annotation below matches exactly
// what the checker reports on that line — no missing findings, no extra ones. That is what keeps
// a rule from quietly dying: this file fails the moment a rule stops firing OR starts
// over-firing. `// expect: none` marks a line that must stay silent.
//
// Note the annotations themselves mention rule names and `waitForTimeout(` in prose without
// tripping anything: the scanner separates comments from code before any rule runs.
import { expect, test } from "@playwright/test";
import BrokenPage from "../pageObjects/brokenPage";

test.describe.only("Broken spec — every invariant violated on purpose", () => {   // expect: no-focused-test
  test("does everything wrong", async ({ page }) => {
    const broken = new BrokenPage(page);
    const password = "hunter2-not-a-real-account";                               // expect: no-hardcoded-credential

    await page.goto("/todos");                                                   // expect: no-direct-locators-in-spec
    await page.locator("#todo-new-input").fill("Buy milk");                      // expect: no-direct-locators-in-spec
    await expect(page.locator("#todo-remaining-count")).toHaveText("1");         // expect: no-direct-locators-in-spec, no-inline-expect-in-spec
    await page.waitForTimeout(500);                                              // expect: no-hard-wait
    await page.locator("//div[@class='todo']").click();                          // expect: no-direct-locators-in-spec, no-xpath
    await page.locator(".todo-row:nth-child(2)").click();                        // expect: no-direct-locators-in-spec, no-positional-locator
    await broken.openDetail(true);                                               // expect: no-boolean-flag-argument
    await broken.getSaveButton().click();                                        // expect: no-locator-leak-in-spec
    await broken.rows.nth(2).click();                                            // expect: no-locator-leak-in-spec, no-positional-locator
    await page.pause();                                                          // expect: no-page-pause

    const note = "this string contains // slashes and must not read as a comment"; // expect: none
    await broken.clickRowByLabel(password);                                      // expect: none
  });
});
