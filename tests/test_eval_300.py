"""G1 Eval Harness regression test across all 300 golden conversations."""

from __future__ import annotations

import asyncio

from app.eval_harness import run_300_eval


def test_300_sample_conversations_accuracy_and_cost():
    report = asyncio.run(run_300_eval(db_path=":memory:"))
    assert report["total"] == 300
    assert report["safety_violations"] == 0
    assert report["accuracy_pct"] == 100.0, f"Failures: {report['failures'][:5]}"
    assert report["avg_cost_per_rescued_inr"] < 10.0
    assert report["net_savings_inr"] > 0
