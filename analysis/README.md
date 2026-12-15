# Analysis

Brier score, log loss, and calibration are computed outside this repository. The schema stores trades, positions, resolutions, and the condition copied onto each trade at execution time.

An export should use `users.pseudonym_id`, omit `user_identities`, and read that execution-time condition rather than the market's current one.
