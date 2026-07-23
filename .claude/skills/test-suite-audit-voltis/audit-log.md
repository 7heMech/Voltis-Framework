# Test suite audit log

One line per audit, appended by the `/test-suite-audit-voltis` skill at the end of each run; committed by
the developer alongside the branch like any other change. This log is the longitudinal
quality measurement — the drift section of each report reads recent lines to judge trend.

Format: `YYYY-MM-DD | scope | level/10 | files F / cases C | confirmed X / suspected Y | note`

<!-- entries below — newest last -->
2026-07-23 | Http/Streaming (request body) | 8/10 | files 6 / cases 61 | confirmed 0 / suspected 3 | Evidence-verified; 2 mutations confirmed cap-boundary + one-shot-mode guards; only polish gaps remain
