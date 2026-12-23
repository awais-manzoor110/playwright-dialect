# Locator policy

Read with SKILL.md invariants 1–2. `ATTR` below means whatever attribute the project's dialect
file reports — `id` by default, `pwid` where `id` is unavailable or owned by someone else.
Never mix two attributes in one codebase; see `<kit>/adapters/test-attribute.md` for choosing
one and wiring it into `playwright.config`.

**If the dialect file says "role and label"**, write `getByRole("button", { name: "Save" })` and
`getByLabel("Name")`, inside page objects like any other locator. The accessible name is what makes
one unique, so a control without a name needs `ATTR`, and so do rows that share one. The rest of
this file is about that attribute.

## Naming scheme

| Case | Pattern | Example |
|---|---|---|
| One-off element | `<screen>-<section>-<thing>` | `login-form-submit-button` |
| Screen-level chrome (no sub-area) | `<screen>-<thing>` | `report-header` |
| Repeated element | `<screen>-<section>-<thing>-${stableKey}` | `orders-list-row-${order.id}` |

Whole words, lowercase, hyphen-separated. No invented abbreviations — reuse one only if the
app already uses it elsewhere. Put the interpolated key **last**, always: the static prefix
then stays greppable across every row, *and* it becomes the handle for positional access when
a test genuinely needs it — `locator('#orders-list [id^="orders-list-row-"]').nth(n)`. A key
placed in the middle gives up both.

## Choosing `stableKey`, in order of preference

1. A backend-assigned id already in the data (`order.id`, `user.id`).
2. A domain key unique by construction (`row.key`, a name the app enforces as unique).
3. A slug derived once and stored on the item, if neither exists.

Index is not on the list. Reaching for `index` in a `v-for` / `.map()` means the real key is
almost certainly already on the item and simply not threaded through yet.

**"But my test is about the third row."** Then position belongs in the query, not the
attribute — `.nth()` over the static prefix, inside the page object
(`references/page-objects.md` → *Addressing by position*). The attribute is a contract every
test shares: bake position into it and the tests that meant "this specific order" inherit
position too, silently. Keep the attribute keyed on data and both kinds of test are served.

The one legitimate index-in-attribute fallback is a list whose items carry no distinguishing
data at all (decorative unlabelled thumbnails), and it must be marked so nobody copies it onto
a list that did have a key:

```js
:id="`gallery-thumb-${index}`" <!-- index ok: thumbnails carry no id/key of their own -->
```

`index ok:` on that line or the line above it is the only suppression the checker accepts.

## Adding the attribute to a component

1. Edit the component that *renders* the element — not a wrapper or slot consumer.
2. Static attribute, or the framework's bound form (`:id`, `id={...}`), per the scheme above.
3. Only for an element a test needs now. An attribute is a contract; don't create it "in case".
4. Keep the change isolated and reviewable apart from any behavioural change in the same file.

## What not to attribute

- Third-party component internals you don't own — label the outer element the library exposes.
- Purely presentational wrappers (a `<div>` that exists for a CSS transition) — label the
  meaningful child.
