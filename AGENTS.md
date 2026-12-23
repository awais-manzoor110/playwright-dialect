# Playwright Dialect: instructions for AI agents

A kit that makes an agent write Playwright tests in the style a project already has, and prove that they
can fail. It has no dependencies. It needs Node 18 or newer.

## If you were asked to install it in a project

1. Go to the folder that holds `playwright.config`. If the project has none, stop and suggest
   `npm init playwright@latest` first.
2. Run this. It asks nothing, and git shows no change afterwards:

   ```bash
   npx --yes github:awais-manzoor110/playwright-dialect
   ```

   It installs the kit for this user only. Add `--ts` or `--js` only when they want another language than their
   tests have, and `--team` only when they ask for the kit to be committed to the repository.
3. Read what it prints. Lines that start with `!` need attention: pass them on to the user.
4. Open `.claude/playwright-conventions.md` and compare it with two or three existing tests. Correct what is
   wrong below its `END GENERATED` line, where a later run leaves it alone.
5. Tell the user which conventions it found, and that they can now ask for a test. They have to start a
   new session first. Never commit or push.

If the project has no tests yet, offer to run the command again with `--scaffold <Feature>`.

## If it is installed and you were asked for a test

For new tests, whether for a feature, a whole user flow or a GitHub issue, read `skills/prove-flow/SKILL.md` and follow
it through to its report. It is under `~/.claude/` and `~/.agents/`, or under `.claude/` in the project. To change a
test that exists, `skills/playwright-authoring/SKILL.md` next to it is enough.

| Role | Who | Job |
|---|---|---|
| Planner | `flow-planner`, a subagent | reads the app and writes down what has to be true |
| Author | you, the main session | writes one test per scenario, runs them, and reports to the user at the end |
| Verifier | `flow-verifier`, a new subagent | checks the plan against the request, breaks the app under each test, and rejects a test that stays green |

Give the planner a strong model and the verifier a mid-range one, not the cheapest. No subagents? Give the planner and the verifier a session of their own, with their file from `agents/` as the prompt.
Whoever wrote a test does not get to judge it.

**Never commit, push or open a pull request on your own.** The user reviews the code first, and asks for it after that.

## If you are changing the kit itself

- `README.md` explains the split: invariants are enforced, dialect is detected and never assumed.
- Plain JavaScript modules and no dependencies. Run `npm test` before a pull request.
- Never bring in names, folders or conventions from a real project, in code, examples, test data or commits.
