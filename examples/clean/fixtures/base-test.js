import { test as base } from "@playwright/test";
import TodoListPage from "../pageObjects/todoListPage.js";

/** @type {ReturnType<typeof base.extend<{ todoListPage: TodoListPage }>>} */
export const test = base.extend({
  todoListPage: async ({ page }, use) => {
    await use(new TodoListPage(page));
  },
});
