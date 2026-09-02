# Adapter: React (and Next.js, Remix, CRA)

Read `test-attribute.md` first. `ATTR` below is that project's choice (`id` or `pwid`).

## Binding

```jsx
<button pwid="orders-summary-save-button">Save</button>

{orders.map((order) => (
  <tr key={order.id} pwid={`orders-list-row-${order.id}`}>
))}
```

`key` is React bookkeeping and never reaches the DOM — it cannot be located, so the attribute
is always a separate prop.

**Lowercase only.** React forwards unknown *lowercase* attributes to the DOM and silently drops
camelCase ones — `pwId` renders nothing at all, with no warning that helps. If an attribute
"isn't in the DOM", check its case first.

## Gotchas

- **Components that don't spread props.** `<Button pwid="…">` reaches the DOM only if `Button`
  does `{...rest}` on its root element. If it doesn't, add the passthrough or put the attribute
  on the nearest element you own — don't wrap the component in a `<div>` just to hold it.
- **Portals.** MUI `Dialog`, Radix, Headless UI and React's own `createPortal` render into
  `document.body`, outside the trigger's subtree. A locator scoped to the trigger's container
  will never find them; locate the portal content from `page`, not from a parent locator.
- **`useId()`** produces values like `:r3:` that change between renders and builds. Never target
  them, and never derive a test attribute from one.
- **Fragments** (`<>…</>`) render no element. The attribute goes on a real child.
- **MUI inputs.** `<TextField pwid="…">` lands on the wrapper, not the `<input>`. Reach the
  input with `inputProps={{ pwid: "…" }}` (v5) / `slotProps={{ htmlInput: { pwid: "…" } }}` (v6+).
- **shadcn / Radix `asChild`** forwards props to the child element — pass the attribute to the
  outer component and it arrives on the rendered child, so don't add it twice.
- **Conditional render vs CSS hide.** `{open && <Panel/>}` removes the node; a `hidden` class
  keeps it. `toBeVisible()` / `toBeHidden()` handle both, so page-object assertions don't need
  to know which the component does. A raw `.count()` check cannot tell them apart.
