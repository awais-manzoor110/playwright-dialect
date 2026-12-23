// Known-good fixture: `node checks/check-specs.js examples/clean` must print "clean".
//
// Documentation only — there is no app behind it. The page object arrives as a fixture, so the spec
// never builds one. Note what is absent: no method-name suffix, no beforeEach, no test-id prefix,
// no tags. Those are dialect, and this example has no project to take a dialect from.
import { test } from "../fixtures/base-test.js";

test.describe("Todo list — add and complete an item", () => {
  test("adding a todo and marking it complete updates the remaining count", async ({ todoListPage }) => {
    await todoListPage.addTodo("Buy milk");
    await todoListPage.expectRemainingCount(1);

    await todoListPage.switchDetail("buy-milk", "shown");
    await todoListPage.expectDetail("buy-milk", "shown");
    await todoListPage.switchDetail("buy-milk", "hidden");
    await todoListPage.expectDetail("buy-milk", "hidden");

    await todoListPage.toggleTodoComplete("buy-milk");
    await todoListPage.expectRemainingCount(0);

    // Position is a page-object concern, so even an ordering assertion stays a plain call.
    await todoListPage.clickTodoByPosition(1);
    await todoListPage.expectTodoOrder(["Buy milk"]);
  });
});
