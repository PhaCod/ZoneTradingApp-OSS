# Indicator calculations and future runtime

Status 2026-11-26: this is a long-term SDK design reference. The implemented terminal includes configurable registry indicators, oscillator panes, ICT/SMC/profile/footprint engines and execution/replay. Arbitrary-script execution remains future work. Native chart/table/scene studies are described in [market-studies.md](market-studies.md).

## Implemented

`features/indicators/calculations.ts` extracts SMA, EMA, RSI, MACD, Bollinger bands, ATR, stochastic, and VWAP from the legacy. Inputs are numeric candles; outputs are timestamped numeric series. Periods must be positive safe integers; invalid periods throw `RangeError`. Bollinger multipliers must be finite/nonnegative. Valid-input behavior preserves warmup and EMA/Wilder seeding.

Legacy semantics requiring a later product decision: RSI with zero losses returns 100 (including a flat seed); VWAP substitutes unit weight for missing/zero volume and accumulates over the supplied range without session resets. MT5 volume is tick count, so this is not exchange traded-volume VWAP. These are trusted built-ins, not a scripting SDK.

`IndicatorPoint` and `IndicatorPlot` are renderer-neutral. Native terminal adapters render registry line plots and separate oscillator panes. Advanced overlays retain their native primitives. The custom registry contains independent Volume Watch, Trendline Architect and ICT MSS/MSB definitions; their scene/table calculations stay separate from line-series outputs and their versioned inputs persist in layouts.

## Future SDK and lifecycle

When an editor feature is implemented, define a small versioned API for metadata, typed inputs, read-only candle windows, numeric series, calculation context, and declarative plots. Separate definitions and saved inputs from calculation instances. Outputs should contain plot identity and structured errors rather than touch chart objects, React, DOM, network, or execution.

Distinguish history replacement, append, current-bar change, rewind, and disposal. Define deterministic warmup/session/time-zone semantics, missing-data treatment, cancellation, and resource budgets before exposing scripts. A later registry may track built-ins, user metadata, versions, and persistence; no registry service is necessary now.

## Compilation and isolation

React owns editor UI. User TypeScript must be parsed/validated and transpiled to JavaScript before execution. Renderers consume normalized outputs; they must never interpret arbitrary script source. Pine compatibility is not planned.

Do not use eval, new Function, or arbitrary source execution in the React main thread. Workers protect responsiveness and can be terminated, but retain platform/network capabilities: they are not complete hostile-code sandboxes. Before implementing untrusted scripts, evaluate a restricted language/AST, capability-limited interpreter, stronger isolated origin/process, or server-side execution. Deny credentials, broker authentication, unrestricted network, DOM, privileged APIs, and trading functions. Apply hard time/memory/output limits and reproducible, versioned execution semantics.

Compilation/runtime errors should become structured diagnostics with phase and source location. Persistence/editor rendering belong outside execution. No compiler runtime, editor, script database, plugin infrastructure, marketplace, or untrusted execution was implemented.
