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
import BrokenPage, { soft } from "../pageObjects/brokenPage";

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
    await broken.revealDetail(true);                                               // expect: no-boolean-flag-argument
    await broken.getBasketButton().click();                                        // expect: no-locator-leak-in-spec
    await broken.rows.nth(2).click();                                            // expect: no-locator-leak-in-spec, no-positional-locator
    await page.pause();                                                          // expect: no-page-pause

    const note = "this string contains // slashes and must not read as a comment"; // expect: none
    await broken.clickRowByLabel(password);                                      // expect: none
  });

  test("adds a todo", async ({ page }) => {                                      // expect: no-assertionless-test
    const todoPage = new BrokenPage(page);
    await todoPage.clickRowByLabel("Buy milk");                                  // expect: none
  });

  test("looks as if it checks", async ({ page }) => {                            // expect: none
    const todoPage = new BrokenPage(page);
    todoPage.clickRowByLabel("Buy milk");                                        // expect: no-missing-await
    todoPage.expectSaved();                                                      // expect: no-missing-await
    expect(true).toBe(true);                                                     // expect: no-hollow-assertion, no-inline-expect-in-spec
    const label = await todoPage.getRowText("1");
    if (label) await todoPage.expectSaved();                                     // expect: no-conditional-assertion
    if (process.env.CI) await todoPage.expectSaved();                            // expect: none
    try {
      await todoPage.expectSaved();
    } catch (error) {                                                            // expect: no-swallowed-failure
      console.log(error);
    }
  });

  test("asserts softly and by polling", async ({ page }) => {                    // expect: none
    const todoPage = new BrokenPage(page);
    await expect.soft(todoPage.rows).toHaveText("Buy milk");                     // expect: no-inline-expect-in-spec
    await expect.poll(() => todoPage.getRowText("1")).toBe("Buy milk");          // expect: no-inline-expect-in-spec
    const label = await todoPage.getRowText("1");
    if (label) await expect.soft(todoPage.rows).toHaveText(label);               // expect: no-conditional-assertion, no-inline-expect-in-spec
  });

  test("asserts through a configured expect", async ({ page }) => {              // expect: none
    const todoPage = new BrokenPage(page);
    await expect.configure({ soft: true })(todoPage.rows).toHaveText("Buy milk"); // expect: no-inline-expect-in-spec
    expect.configure({ timeout: 1000 })(todoPage.rows).toHaveText("Buy milk");   // expect: no-missing-await, no-inline-expect-in-spec
    const softly = expect.configure({ soft: true });                             // expect: no-inline-expect-in-spec
    await softly(todoPage.rows).toHaveText("Buy milk");                          // expect: no-inline-expect-in-spec
    softly(todoPage.rows).toBeVisible();                                         // expect: no-missing-await, no-inline-expect-in-spec
  });

  test("asserts through a helper set up in another file", async ({ page }) => {  // expect: none
    const todoPage = new BrokenPage(page);
    await soft(todoPage.rows).toHaveText("Buy milk");                            // expect: no-inline-expect-in-spec
    await todoPage.getRowText(Number("1").toFixed());                            // expect: none
  });

  test.skip("comes back one day", async ({ page }) => {                          // expect: no-skipped-test
    await new BrokenPage(page).expectSaved();
  });

  // FIXME: the import job is being rewritten, back in March (web team)
  test.fixme("comes back in March", async ({ page }) => {                        // expect: none
    await new BrokenPage(page).expectSaved();
  });

  test("copies a todo", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "only Chromium can read the clipboard"); // expect: none
    await new BrokenPage(page).expectSaved();
  });
});
