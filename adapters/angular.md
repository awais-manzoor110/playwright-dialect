# Adapter: Angular

Read `test-attribute.md` first. `ATTR` below is that project's choice (`id` or `pwid`).

## Binding

```html
<!-- static -->
<button pwid="orders-summary-save-button">Save</button>

<!-- bound: pwid is NOT a DOM property, so [pwid] throws. Use [attr.pwid]. -->
<tr *ngFor="let order of orders; trackBy: trackByOrderId"
    [attr.pwid]="'orders-list-row-' + order.id">
```

`[id]="…"` does work (`id` *is* a property), which is the one case where the two forms differ.
Everything custom goes through `[attr.…]`.

For a component's own host element:

```ts
@HostBinding("attr.pwid") readonly pwid = "orders-summary-panel";
```

## Gotchas

- **`[pwid]="x"` is a template error**, not a silent no-op: "Can't bind to 'pwid' since it isn't
  a known property". That error means `[attr.pwid]`, every time.
- **Angular Material generates ids** — `mat-input-0`, `mat-select-3`, `cdk-overlay-2` — numbered
  by instantiation order. Never target them; they renumber when anything upstream mounts.
- **The CDK overlay container.** Dialogs, menus, selects, tooltips and autocompletes render into
  `.cdk-overlay-container` at body level, outside the component's own subtree. Locate them from
  `page`, not from a parent locator.
- **Material form fields.** Put the attribute on the `<input matInput>`, not the
  `<mat-form-field>` wrapper, or you'll be asserting on a container that is always "visible".
- **`<ng-container>` renders no element** — nothing to attribute. Same for `<ng-template>`.
- **`*ngFor` with `let i = index`** is the invariant-2 trap. `trackBy` already forces you to name
  the item's stable identity; use that same field in the attribute.
- **`*ngIf` vs `[hidden]`/`[class]`.** `*ngIf` removes the node, the others keep it hidden.
  `toBeVisible()` / `toBeHidden()` cover both; `.count()` does not.
- **Standalone vs module components** makes no difference to any of this.
