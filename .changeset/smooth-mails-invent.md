---
"outbound-sdk": minor
---

- `insights.anomalies` tests days with no vendor row as zero once the metric has `min_baseline_points` earlier points, and keeps flagged outliers out of later baselines.
- A capped `pipeline_forecast` returns `high: null` and says “at least about” rather than presenting a capped range.
- `step_funnel` pluralizes reply and message counts and names unknown totals.
- EmailBison notes sends tied to steps missing from the current sequence.
