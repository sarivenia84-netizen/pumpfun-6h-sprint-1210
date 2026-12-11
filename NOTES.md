# Why DEFAULT_PARAMS is kept as-is

The development-window parameters in DEFAULT_PARAMS were selected with tools/sweep.ts by favoring broad stable grid regions instead of the single highest-scoring cell. A stopLoss of 0.04, trail of 0.1, minBuys of 20, and minNetSol of 0.2 proved optimal on the dev window — tighter or looser settings collapsed to losses. The minAge of 500 slots ensures only mature curves are considered, while maxEntries of 10 caps total position count.

# How sizing works

Cash-fraction stake is capped by the harness order cap. The strategy computes `desiredAmount` from `stakeFrac * freeCash` (default 0.5) or `initialSol` (default 1.0), then applies multiple caps: the per-mint `maxBuyLamports` from real-reserve bps, `maxChunkSol` per-order ceiling, `maxExposureSol` aggregate drawdown limit, and `freeCash - txFee` remaining cash. The final `amount` is the minimum of all caps and must exceed `minBuySol` (0.01) to submit.

# Guardrail bar

The guardrail triggers when 20 coins complete 0.01 SOL round trips within the tracking window. If max drawdown reaches 50% of aggregate exposure, new entries are suppressed. This protects against prolonged drawdown periods while allowing the strategy to recover from normal variance.
