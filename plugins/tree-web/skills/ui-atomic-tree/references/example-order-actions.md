# Example: one button's text on a shop's order page

A made-up web shop. A tester's ticket, frontend #24 (SHOP-24):

> **Order page: "Delete" sounds as if the order disappears.** Say "Cancel order". A shop keeper
> can't cancel and sees nothing there; tell them "Ask the shop owner to cancel this order."

## What the code said

Searching for "Delete" gives one hit, `CANCEL_LABEL` in `orderActions.ts`. Reading on from the
order page's template turned a one-word ticket into five places and two questions:

- **The constant has three uses**: the button, the title of its confirm dialog, and a menu item on
  another page, the order list's card. The ticket doesn't mention that page: ❓1.
- **The hint's text isn't where it seems.** `roleHint` returns the keeper's text, but the template
  calls `actionHint`, which answers first when the order isn't open. The ticket's new text would
  never show on a sent order: ❓2.
- **The keeper has no button at all** (`canCancel`), so the button's new text says for whom it is.
- "You can delete the order…" says "delete" too. The ticket didn't list it, but its reason covers
  it, so it changes, and the reader can see that it does.

## The tree

`example-order-actions.tree.json` beside this file, as the chain rendered it:

```
Role                          app/composables/useViewer.ts:1  viewer: crew, keeper or owner

Page: Order <code>            app/pages/orders/[code].vue:8
└─ Section: <OrderActions>    [code].vue:10
   ├─ hint                    app/components/order/OrderActions.vue:9
   │  ├─ order not open       app/utils/orderActions.ts:8  all roles: "This order is on its way."  ❓2
   │  └─ order open           orderActions.ts:12  crew, owner: "You can delete the order until it is sent."
   │                          → [#24] "You can cancel the order until it is sent." · keeper: no hint
   │                          → [#24] "Ask the shop owner to cancel this order."
   ├─ button (danger)         OrderActions.vue:13  crew, owner: "Delete" → [#24] "Cancel order"  not for keeper
   ├─ dialog title            OrderActions.vue:18  crew, owner: "Delete" → [#24] "Cancel order"
   └─ button "Print receipt"  OrderActions.vue:17  (unchanged, not in the ticket)  all roles

Page: Orders                  app/pages/orders/index.vue:8
└─ Item: <OrderCard>, menu    app/components/order/OrderCard.vue:11  crew, owner: "Delete", the same CANCEL_LABEL  ❓1

❓1 (Orders page → card → menu, crew and owner) The ticket names only the order page, but the menu on each card of the
   Orders page takes its "Delete" from the same constant. Should it say "Cancel order" too?
   ★ a  Yes, change the constant: one action, one name
     b  No, only the order page, with a text of its own

❓2 (order page → hint, keeper, order not open) The hint of an order that isn't open is chosen before the role is looked
   at, so on a sent order a keeper reads "This order is on its way." and not the ticket's new text. Keep that?
   ★ a  Keep it: nobody can cancel a sent order, the owner neither
     b  A keeper reads the new text on every order
```

## The questions, in words

**❓1 (Orders page → card → menu, crew and owner).** The card's menu takes "Delete" from the same
constant. Changing the constant gives one action one name. Leaving the card alone needs a second
text, and the same action is then called two things on two pages.

**❓2 (order page → hint, keeper).** On a sent order the keeper reads "This order is on its way."
Sending them to the owner there would be no help: the owner's button is disabled as well.

## After the answers

The user chose a on both. Each option's `apply` holds the patches, so the chain drew this, and it
went into the plan:

```
Role                          app/composables/useViewer.ts:1  viewer: crew, keeper or owner

Page: Order <code>            app/pages/orders/[code].vue:8
└─ Section: <OrderActions>    [code].vue:10
   ├─ hint                    app/components/order/OrderActions.vue:9
   │  ├─ order not open       app/utils/orderActions.ts:8  all roles: "This order is on its way."
   │  │                       (unchanged, the owner can't cancel it either)
   │  └─ order open           orderActions.ts:12  crew, owner: "You can delete the order until it is sent."
   │                          → [#24] "You can cancel the order until it is sent." · keeper: no hint
   │                          → [#24] "Ask the shop owner to cancel this order."
   ├─ button (danger)         OrderActions.vue:13  crew, owner: "Delete" → [#24] "Cancel order"  not for keeper
   ├─ dialog title            OrderActions.vue:18  crew, owner: "Delete" → [#24] "Cancel order"
   └─ button "Print receipt"  OrderActions.vue:17  (unchanged, not in the ticket)  all roles

Page: Orders                  app/pages/orders/index.vue:8
└─ Item: <OrderCard>, menu    app/components/order/OrderCard.vue:11  crew, owner: "Delete" → [#24] "Cancel order"

❓1 → Yes, change the constant: one action, one name

❓2 → Keep it: nobody can cancel a sent order, the owner neither
```
