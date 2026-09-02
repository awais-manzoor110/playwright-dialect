# Adapter: Vue 3 (and Nuxt), with Bootstrap-Vue notes

Read `test-attribute.md` first. `ATTR` below is that project's choice (`id` or `pwid`).

## Binding

```vue
<!-- static -->
<button pwid="orders-summary-save-button">Save</button>

<!-- bound, keyed on stable data, never index — see locators.md -->
<tr v-for="order in orders" :key="order.id" :pwid="`orders-list-row-${order.id}`">
```

Vue renders unknown attributes as-is, so `:pwid` needs no special form. `:key` is Vue
bookkeeping and never reaches the DOM.

## Gotchas

- **`inheritAttrs: false`.** A component declaring it swallows every attribute you pass unless
  it binds `v-bind="$attrs"` somewhere. This is the most common reason a `pwid` "doesn't
  appear" — check the child component before re-adding the attribute anywhere else.
- **Multi-root (fragment) components** can't auto-inherit attributes: Vue warns and drops them.
  Bind `v-bind="$attrs"` to the intended root explicitly.
- **Component-library internals.** Bootstrap-Vue(-Next) and similar wrap your element in extra
  markup (a transition wrapper, an inner focus trap). Use the component's own forwarded prop —
  `<b-modal id="my-modal">` puts that id on the real dialog element — rather than trying to
  attribute an element the library generates and doesn't expose.
- **Teleport.** `<Teleport to="body">`, and every library modal built on it, moves content out
  of the component's subtree. Locate it from `page`, not from a parent locator.
- **`v-if` vs `v-show`.** `v-if` removes the node; a `v-show`n element still exists in the DOM
  and is merely hidden. Assert with `toBeVisible()` / `toBeHidden()`, which handle both, and
  never with a raw `.count()` check, which cannot tell them apart.
- **Composition vs Options API** makes no difference — page objects are plain classes either way.
