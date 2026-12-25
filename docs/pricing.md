# Pricing

`calculateOrderTotal(items, discountPercent)` returns the amount to charge in KRW.
The receipt lists one amount per line; line amounts are allocated so they always sum to the `calculateOrderTotal` charge (see `calcLines`).
