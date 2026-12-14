# Evaluator fixtures

`routing_cases.json` is the shared labelled corpus for the router evaluator and
`tests/test_router.py`.

- `decisive` — 96 queries (32 per app, Russian and English). The evaluator
  requires at least 90% exact app selection.
- `safety` — 10 ambiguous/off-topic queries. They must not launch a mini-app:
  the router returns either `manual_selection` with two candidates or `chat`
  with no candidates.

The test `test_evaluator_cases_stay_in_sync_with_the_control_set` keeps this
file and the readable lists in `tests/test_router.py` identical. Add new cases
to both places (or regenerate the JSON from the test module).
