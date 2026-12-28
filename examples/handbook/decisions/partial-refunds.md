# Partial refunds use the standard route

{status:green:Accepted} {date:2026-12-19}

> [!DECISION]
> Send partial refunds through the standard refund route, even inside the reversal window.

## Context

Card networks reverse a payment in full or not at all. A partial reversal would need a full reversal and a new charge.

## Options

| Option | For | Against |
|---|---|---|
| Standard route | Works everywhere today | Customer waits three to five days |
| Reverse and charge again | Instant | Two lines on the statement, and the new charge can fail |

## Consequences

Support sees the expected arrival date for partial refunds. We look at this again if more than 20% of refunds are partial.
