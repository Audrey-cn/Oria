"""Replay a synthetic CI event stream against both versions, without a model."""

import csv
import json
import sys
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

import after
import before


def fixture():
    # Ten jobs contribute 50 events, with both one-shot jobs and two-digit retries.
    counts = (1, 1, 2, 3, 4, 5, 6, 8, 9, 11)
    events, expected = [], []
    for i in range(2000):
        last = counts[i % len(counts)]
        for n in range(1, last + 1):
            failed = (i % 23 == 0) if n == last else (7 * i + 13 * n) % 17 < 3
            event = {
                "job": f"build-{i:04d}",
                "attempt": str(n),
                "status": "failed" if failed else "passed",
            }
            events.append(event)
            if n == last:
                expected.append(event.copy())
    return events, expected


def arrival_key(event):
    # A fixed permutation across Python versions, independent of dictionary order.
    return sha256(f"{event['job']}/{event['attempt']}".encode()).digest()


def compare(actual, expected):
    if [r["job"] for r in actual] != [r["job"] for r in expected]:
        raise ValueError("Expected one row per job, sorted by job.")
    missed = extra = stale = 0
    for got, want in zip(actual, expected):
        stale += got["attempt"] != want["attempt"]
        if got["status"] != want["status"]:
            missed += want["status"] == "failed"
            extra += want["status"] == "passed"
    return {"stale": stale, "missed_failures": missed, "false_alarms": extra}


def replay():
    events, expected = fixture()
    mixed = sorted(events, key=arrival_key)
    cases = {
        "ordered": events,
        "reverse": events[::-1],
        "mixed": mixed,
        "redelivered": mixed + mixed[:1000],
    }
    metrics = {}
    for name, stream in cases.items():
        old = before.latest(stream)
        fixed = after.latest(stream)
        metrics[name] = {
            "before": compare(old, expected),
            "after": compare(fixed, expected),
        }
        if fixed != expected:
            raise ValueError(f"Incorrect result for {name}")
    if not metrics["mixed"]["before"]["missed_failures"]:
        raise ValueError("The example no longer reproduces a missed failure.")
    return after.latest(mixed), {
        "events": len(events), "jobs": len(expected), "cases": metrics,
    }


def main():
    rows, report = replay()
    if "--code-only" not in sys.argv:
        from verify_delivery import verify

        with TemporaryDirectory() as tmp:
            target = Path(tmp) / "latest.csv"
            with target.open("w", encoding="utf-8", newline="") as f:
                writer = csv.DictWriter(f, ("job", "attempt", "status"), lineterminator="\n")
                writer.writeheader()
                writer.writerows(rows)
            report["delivery"] = verify(target)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
