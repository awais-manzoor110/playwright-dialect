# <The flow, such as "Place an order">

<!--
What this flow promises its user, written down before any test is. Ask for tests and the planner writes it, or
copy it to playwright-flows/<flow>.md yourself. Then:

    node <kit>/checks/verify-flow.js --contract playwright-flows/<flow>.md --check   # is it complete?
    node <kit>/checks/verify-flow.js --contract playwright-flows/<flow>.md           # do the tests prove it?

A test belongs to a scenario when its title contains the scenario's title.
-->

- **Who:** <who does this, and in what state: signed in, with two items in the cart>
- **Goal:** <what they want to have when it is over>

## <what the test proves, such as "a placed order is still in the history after a reload">

- **Do:** <the steps, as the user takes them>
- **See:** <what is on the page right away, in its own words and numbers>
- **Lasts:** <where the result can still be found later: after a reload, or by the next person who needs it>
- **Request:** <POST /api/orders>
- **Catches:** <the bug that would slip through without this test>

<!--
**Lasts:** is held against the test. Unless it starts with "nothing", the test has to reload, open another page or
come back as another user after the request, and check there.

**Request:** is what gets broken to see whether the test notices. A query counts when you write it, as in
POST /ajax.php?action=save. After it, in brackets:

    (once)        it must happen exactly once, whatever the user clicks
    (with payment) two things have to come of it: the order, and its payment. Any field will do, by the name it
                  has in what the app sends when the page is opened again. It goes missing, and then its
                  figures are wrong, so check the exact amount. (with amount) is about that figure alone
    (refused)     the app, or a mock in the test, says no, and that is the point
    (read-only)   it calculates or reads, although it is not a GET
    (never sent)  the point is that the app does not even ask
    none          the scenario needs no request at all

Nothing can be broken in the last two, so someone has to read those tests.

**Backend:** is a line you add under **Catches:**, only when the page can look right while something behind it is wrong:

    - **Backend:** the payment provider holds $42.00 for this order. Checked by `tests/api/payment.spec.ts`

Without "checked by" and a file or a link, it is a warning that a backend test is still needed. It never fails a run.
A (with ...) scenario is asked for this line. Write "none" when the page shows all there is.
-->

## Not tested

<What was left out, and why. Questions only the team can answer belong here too.>
