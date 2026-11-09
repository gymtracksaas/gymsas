# Lifecycle fixtures

`valid-state.json` is the strict empty v1 state. All identities in tests are synthetic.

`../../lifecycle-contract.test.mjs` builds full event sequences with distinct immutable receipt references. It covers DEV integration, config-only, PROD release, failed/unknown attempts, restart, hotfix transfer and nominated DEV reconciliation. The worked P/A/B/C/H cases test both PROD-at-P and already-applied-A/B observations. See `docs/delivery-contracts.md` for event ownership, gates and future persistence requirements.

These fixtures exercise pure decisions. They provide no authenticated service observations or durable storage.
