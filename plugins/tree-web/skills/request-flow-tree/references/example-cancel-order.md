# Example: a shop's `POST /orders/:code/cancel`

A made-up web shop. A tester's ticket, backend #25 (SHOP-25):

> **An order that was already sent can still be cancelled.** `POST /orders/A-17/cancel` answers 200
> and the products go back in stock while the parcel is on its way. Expected: 409
> `ORDER_ALREADY_SENT`.

## What the code said

- **Four checks come before the business rule**, in this order: session, role, body, known code. A
  keeper who cancels a sent order gets 403, not the new 409, because the role is checked first.
- **`answerErrors` decides the 404.** `cancelOrder` only raises `NotFound`; the wrapper around every
  route turns it into the response.
- **A second cancel answers 200 and writes nothing.** That stays: the new check must not turn it
  into a 409.
- **`cancelOrder` has another caller.** `POST /warehouse/lost-parcels` cancels orders that were
  sent, on purpose. Where the new check goes decides whether that still works: ❓1.

## The tree

`example-cancel-order.tree.json` beside this file, as the chain rendered it:

```
Client: the order page   body: {"reason": "<text>"}

Before the handler
├─ requestId             src/server.ts:9
├─ answerErrors          server.ts:10  an error from below: turned into a 404 or 500
├─ requireSession        src/http/session.ts:3  ⇢ 401 NO_SESSION
└─ requireRole           src/order/routes.ts:7  crew, owner: go on · keeper, warehouse: refused  ⇢ 403 ROLE_NOT_ALLOWED

Handler                  src/order/routes.ts:7
├─ body                  src/order/routes.ts:9  reason: 3 to 200 characters  ⇢ 422 {errors}
└─ cancelOrder           src/order/cancelOrder.ts:5
   ├─ unknown code       cancelOrder.ts:7  ⇢ 404 ORDER_NOT_FOUND
   ├─ already cancelled  cancelOrder.ts:8  sent twice: the order as it is, nothing written
   │                     (unchanged, a repeated request is safe)  ⇢ 200
   ├─ already sent       crew, owner: cancelled, 200 → [#25] 409 ORDER_ALREADY_SENT  ❓1
   └─ orderStore.cancel  src/order/orderStore.ts:4  one transaction: orders, order_events, stock
                         (unchanged, what it writes is right)

Response                 src/order/routes.ts:11  cancelled: 200 {"code": "<code>", "status": "cancelled"}

Also calls cancelOrder   src/warehouse/routes.ts:7  POST /warehouse/lost-parcels: cancels an order that was sent

❓1 (handler or cancelOrder, order already sent) The warehouse cancels a sent order through the same cancelOrder when its
   parcel is lost. Where should the new refusal live?
   ★ a  In the handler: only this request is refused
     b  In cancelOrder: one rule for every caller
```

The step "already sent" has no location, because no code checks it yet. Its new response is a value
and not an `exit`, since an answer can change a value.

## The question, in words

**❓1 (handler or `cancelOrder`, order already sent).** The obvious place is `cancelOrder`, beside
the "already cancelled" check. There it would also refuse the warehouse, and a lost parcel's order
would stay open. In the handler it refuses only people, and the next route that cancels an order has
to think of it again.

## After the answer

The user chose a. The option's patches marked the warehouse's route as unchanged, so the plan and
the reviewer both see that it was thought of:

```
Client: the order page   body: {"reason": "<text>"}

Before the handler
├─ requestId             src/server.ts:9
├─ answerErrors          server.ts:10  an error from below: turned into a 404 or 500
├─ requireSession        src/http/session.ts:3  ⇢ 401 NO_SESSION
└─ requireRole           src/order/routes.ts:7  crew, owner: go on · keeper, warehouse: refused  ⇢ 403 ROLE_NOT_ALLOWED

Handler                  src/order/routes.ts:7
├─ body                  src/order/routes.ts:9  reason: 3 to 200 characters  ⇢ 422 {errors}
└─ cancelOrder           src/order/cancelOrder.ts:5
   ├─ unknown code       cancelOrder.ts:7  ⇢ 404 ORDER_NOT_FOUND
   ├─ already cancelled  cancelOrder.ts:8  sent twice: the order as it is, nothing written
   │                     (unchanged, a repeated request is safe)  ⇢ 200
   ├─ already sent       crew, owner: cancelled, 200 → [#25] 409 ORDER_ALREADY_SENT
   │                     → [#25] checked in the handler, before cancelOrder
   └─ orderStore.cancel  src/order/orderStore.ts:4  one transaction: orders, order_events, stock
                         (unchanged, what it writes is right)

Response                 src/order/routes.ts:11  cancelled: 200 {"code": "<code>", "status": "cancelled"}

Also calls cancelOrder   src/warehouse/routes.ts:7  POST /warehouse/lost-parcels: cancels an order that was sent
                         (unchanged, a lost parcel still cancels its order)

❓1 → In the handler: only this request is refused
```
