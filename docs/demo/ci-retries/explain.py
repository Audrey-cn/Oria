"""Trace one job from the shuffled synthetic CI replay using only Python."""

from replay import after, arrival_key, before, fixture


def main():
    events, expected = fixture()
    job = "build-0069"
    arrivals = sorted((e for e in events if e["job"] == job), key=arrival_key)
    original = before.latest(arrivals)[0]
    fixed = after.latest(arrivals)[0]
    target = next(e for e in expected if e["job"] == job)

    print(job, "in arrival order")
    for event in arrivals:
        print(f"  attempt {event['attempt']:>2}  {event['status']}")
    for label, row in (("Before", original), ("After", fixed)):
        print(f"{label}  attempt {row['attempt']}  {row['status']}")
    if original["status"] == target["status"] or fixed != target:
        raise SystemExit("The example no longer shows a missed failure and its fix.")


if __name__ == "__main__":
    main()
