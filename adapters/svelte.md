# Adapter: Svelte / SvelteKit

Read `test-attribute.md` first. `ATTR` below is that project's choice (`id` or `pwid`).

## Binding

```svelte
<button pwid="orders-summary-save-button">Save</button>

{#each orders as order (order.id)}
  <tr pwid={`orders-list-row-${order.id}`}>
{/each}
```

Svelte passes unknown attributes straight through, so no `attr.`-style prefix is needed. The
keyed `{#each … (order.id)}` form is already the invariant-2 key — use the same field in the
attribute rather than `{#each orders as order, i}`.

## Gotchas

- **Attribute forwarding into a component.** `<Button pwid="…">` reaches the DOM only if the
  component spreads the rest props onto its root: `{...$$restProps}` in Svelte 4, or
  `let { ...rest } = $props()` then `{...rest}` in Svelte 5 runes. Without the spread it is
  dropped silently.
- **Scoped styles are hashed** (`s-a1b2c3`), regenerated on any style edit. This is the clearest
  possible argument for never locating by class.
- **`<slot>` / `{@render}` and `<svelte:fragment>`** render no element of their own — attribute
  the content, not the slot.
- **`<svelte:element this={tag}>`** forwards attributes normally, so a dynamic tag is fine.
- **Portal actions** (`use:portal`) move the node to `document.body` after mount, out of the
  component's subtree. Locate that content from `page`.
- **`{#if}` vs `class:hidden`.** The first removes the node, the second hides it.
  `toBeVisible()` / `toBeHidden()` handle both; `.count()` does not.
