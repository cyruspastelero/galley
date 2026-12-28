# Instant refunds

{status:blue:In progress} Updated {date:2026-12-28}

Refunds take three to five days today, and "where is my refund" is the most common support question. This plan moves
card refunds under the original payment window to **under a minute**.

> [!NOTE]
> This is a sample document. The product, people and numbers are invented to show what Galley can do.

## Scope

| Part | Owner | State | Due |
|---|---|---|---:|
| Refund API | Mara | {status:green:Done} | {date:2027-01-08} |
| Ledger entries | Jonas | {status:blue:In progress} | {date:2027-01-15} |
| Support console | Priya | {status:neutral:To do} | {date:2027-01-22} |
| Partner webhooks | Mara | {status:red:Blocked} | {date:2027-01-29} |

## How it works

```mermaid
flowchart LR
  A[Support console] --> B[Refund API]
  B --> C{Inside window?}
  C -->|Yes| D[Instant reversal]
  C -->|No| E[Standard refund]
  D --> F[(Ledger)]
  E --> F
```

The API checks the payment window first, because a reversal is free and a refund is not.

```typescript
export async function refund(payment: Payment, amount: Money): Promise<Refund> {
  const isReversible = payment.capturedAt > hoursAgo(24);
  return isReversible ? reverse(payment, amount) : createRefund(payment, amount);
}
```

> [!DECISION]
> Partial refunds always use the standard route. See [the decision record](../decisions/partial-refunds.md).

## Risks

> [!WARNING]
> A reversal that times out may still have gone through. Retry with the same idempotency key, never a new one.

<details>
<summary>What happened in the November trial</summary>

Two of 412 reversals were sent twice because the worker restarted between the call and the ledger write. Both were
caught by the nightly check. The fix writes the ledger entry first, in a pending state.

</details>

## Before launch

- [x] Agree the payment window with finance
- [x] Load test at twice the peak
- [ ] Write the runbook
  - [x] Timeouts
  - [ ] Partner outage
- [ ] Turn on for 5% of merchants
