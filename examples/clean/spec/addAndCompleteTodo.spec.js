// Known-good fixture: `node checks/check-specs.js examples/clean` must print "clean".
//
// Documentation only — there is no app behind it. Note what is absent: no method-name suffix,
// no beforeEach, no fixture beyond `page`, no test-id prefix, no tags. Those are dialect, and
// this fixture has no project to take a dialect from, so it invents none.
import { test } from "@playwright/test";
import TodoListPage from "../pageObjects/todoListPage.js";

test.describe("Todo list — add and complete an item", () => {
  test("adding a todo and marking it complete updates the remaining count", async ({ page }) => {
    const todoList = new TodoListPage(page);

    await todoList.addTodo("Buy milk");
    await todoList.expectRemainingCount(1);

    await todoList.clickTodoDetailButton("Open", "buy-milk");
    await todoList.expectTodoDetailVisibility("Visible", "buy-milk");
    await todoList.clickTodoDetailButton("Close", "buy-milk");
    await todoList.expectTodoDetailVisibility("Hidden", "buy-milk");

    await todoList.toggleTodoComplete("buy-milk");
    await todoList.expectRemainingCount(0);

    // Position is a page-object concern, so even an ordering assertion stays a plain call.
    await todoList.clickTodoByPosition(1);
    await todoList.expectTodoOrder(["Buy milk"]);
  });
});
