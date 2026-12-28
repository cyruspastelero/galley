# Refund timeouts

> [!CAUTION]
> If the ledger check below shows a mismatch, stop and page the payments on-call. Do not retry.

## Symptoms

- The refund error rate goes above 2% for five minutes
- Support reports refunds stuck on "Processing"

![Refund error rate during a timeout](../assets/error-rate.svg)

## Check first

```sh
payments refunds list --state pending --older-than 5m
payments ledger verify --since 1h
```

## Fix

1. Confirm the provider's status page shows no incident.
2. Replay the pending refunds. The tool reuses the original idempotency key.
   ```sh
   payments refunds replay --state pending
   ```
3. Watch the error rate for ten minutes.

> [!TIP]
> Press <kbd>r</kbd> on the dashboard to refresh without reloading.
