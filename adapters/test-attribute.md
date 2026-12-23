# Choosing the test attribute

One attribute per codebase, never two. Decide once, record it in the project's conventions
file, and use it everywhere. A suite that locates by role and label needs one as well, only less
often: where neither is unique.

## Decision order

1. **What the project already uses.** The dialect file's "Test attribute" row wins over taste.
2. **`id`**, if the app controls it and it is free.
3. **`pwid`**, a dedicated attribute owned by the tests, when `id` isn't usable.

## When `id` isn't usable

- A component library generates or overwrites it (`mat-input-0`, a Bootstrap collapse target,
  anything ending in a render-order counter). Generated ids are unstable by construction.
- `id` is load-bearing for accessibility on that element — `label[for]`, `aria-labelledby`,
  `aria-describedby`, `<a href="#…">`. Retargeting it for a test changes behaviour, which
  invariant 1's "non-behavioural affordance" licence does not cover.
- The framework auto-generates ids for hydration (React `useId`, Angular internals). Never
  target those values; they change between renders and builds.
- Two apps share a page (micro-frontends, an embedded widget) and `id` uniqueness isn't yours
  to guarantee.

In any of those cases the element gets a `pwid` instead. Mixing is what you're avoiding: pick
`pwid` for the whole codebase if a meaningful slice of it needs `pwid`.

## Wiring `pwid` into Playwright

```ts
// playwright.config.ts
export default defineConfig({
  use: { testIdAttribute: "pwid" },
});
```

`page.getByTestId("orders-list-row-42")` then resolves `[pwid="orders-list-row-42"]`, exact
match by default. Prefix and positional access still work through a plain CSS locator:
`page.locator('#orders-list [pwid^="orders-list-row-"]').nth(n)`.

Either form is fine — both stay inside page objects (invariant 3), so the spec never sees which
one you chose. `getByTestId` reads better; the CSS form is what you need for prefix matching.

## `pwid` vs `data-testid` vs `data-pwid`

`pwid` is short, unambiguous in a grep, and obviously test-owned. The tradeoff is honest:
`data-*` is the only *standard* place for custom attributes, so a strict HTML validator or an
`eslint-plugin-jsx-a11y`-style lint may object to `pwid`. If a project enforces valid HTML, use
`data-pwid` and set `testIdAttribute` to that — the naming scheme and every rule are unchanged.

Frameworks pass `pwid` through to the DOM unmodified (React ≥16 for lowercase attributes, Vue,
Svelte; Angular needs `[attr.pwid]` for the bound form). Per-framework details in this folder.

## Rules that carry over unchanged

- **Unique document-wide**, exactly like `id`: `[pwid="x"]` must resolve to one element. The
  one deliberate exception is the shared static prefix that makes positional access possible.
- **Keyed on data, never index** (invariant 2) — the attribute changes, the rule doesn't.
- **Only on elements a test needs now.** An attribute is a contract.
- **Shadow DOM:** Playwright's CSS engine pierces *open* shadow roots, so `[pwid=…]` and `#id`
  both reach inside a web component. A *closed* root is unreachable — the attribute has to go
  on an element the host exposes.
- **Stripping for production** (a Babel/Vite plugin that removes `pwid` from prod builds) is
  possible, but it means the artefact you ship is not the artefact you tested. Don't, unless
  someone insists — and then never run the suite against a stripped build.
