# Place an order

- **Who:** anyone who opens the page
- **Goal:** place an order and find it back later

## the order is kept

- **Do:** type a name, press "Order"
- **See:** "Order 1041 placed", with the number the app gave it
- **Lasts:** after a reload the list shows it
- **Request:** `POST /api/orders`
- **Catches:** the page says "placed" but nothing was saved

## a double click places one order

- **Do:** type a name, double-click "Order"
- **See:** "Order 1041 placed"
- **Lasts:** after a reload the list shows it exactly once
- **Request:** `POST /api/orders` (once)
- **Catches:** two orders, and two invoices, for one impatient click

## a double click is harmless

- **Do:** the same, but this test only looks whether the name is mentioned
- **See:** "Order 1041 placed"
- **Lasts:** after a reload the list shows it exactly once
- **Request:** `POST /api/orders` (once)
- **Catches:** the same bug, if only the test counted

## the payment is kept with the order

- **Do:** type a name, press "Order"
- **See:** "Order 1041 placed"
- **Lasts:** after a reload the list says that $42.00 was paid
- **Request:** `POST /api/orders` (with payment)
- **Catches:** the order is saved and its payment is not, or with another amount
- **Backend:** the payment provider holds $42.00 for this order

## the amount is taken for granted

- **Do:** the same, but this test only looks whether the order is paid
- **See:** "Order 1041 placed"
- **Lasts:** after a reload the list says that $42.00 was paid
- **Request:** `POST /api/orders` (with payment)
- **Catches:** the same bug, if only the test looked at the amount
- **Backend:** none, the scenario above asks for it

## the payment is taken for granted

- **Do:** the same, but this test only looks whether the order is in the list
- **See:** "Order 1041 placed"
- **Lasts:** after a reload the list says that the order is paid
- **Request:** `POST /api/orders` (with payment)
- **Catches:** the same bug, if only the test looked at the payment
- **Backend:** none, the scenario above asks for it

## a declined card is named as the reason

- **Do:** place an order, then another with a card the bank declines
- **See:** "Card declined"
- **Lasts:** after a reload the list shows the first order and not the second
- **Request:** `POST /api/orders` (refused)
- **Catches:** the customer waits for an order that was never paid

## a declined card is not looked up

- **Do:** the same, but this test never opens the list again
- **See:** "Card declined"
- **Lasts:** after a reload the list does not show the order
- **Request:** `POST /api/orders` (refused)
- **Catches:** the same bug, if only the test went to look

## a declined card leaves a message

- **Do:** the same, but this test accepts any message, "Order 1041 placed" included
- **See:** "Card declined"
- **Lasts:** nothing, because nothing was saved
- **Request:** `POST /api/orders` (refused)
- **Catches:** the same bug, if only the test read the message

## an outage is reported

- **Do:** order while the app cannot save, which the test imitates with a mock
- **See:** "Something went wrong"
- **Lasts:** nothing, because nothing was saved
- **Request:** `POST /api/orders` (refused)
- **Catches:** an order that vanishes without a word

## an order without a name is not sent

- **Do:** press "Order" with the field left empty
- **See:** "Give it a name first"
- **Lasts:** nothing, because nothing was saved
- **Request:** `POST /api/orders` (never sent)
- **Catches:** nameless orders in the list

## the list shows the names

- **Do:** open the page after placing an order
- **See:** the name of that order
- **Lasts:** nothing is saved by looking
- **Request:** `GET /api/orders`
- **Catches:** the names in the list belong to other orders

## the list is filled

- **Do:** the same, but this test only looks whether there is anything in the list
- **See:** the name of that order
- **Lasts:** nothing is saved by looking
- **Request:** `GET /api/orders`
- **Catches:** the same bug, if only the test read the names

## another customer never sees the order

- **Do:** open the page as someone else
- **See:** a list without that order
- **Lasts:** the same after a reload
- **Request:** `GET /api/orders`
- **Catches:** one customer reading the orders of another

## Not tested

The last scenario has no test, on purpose: `verify-flow.js` has to say that it is missing.
