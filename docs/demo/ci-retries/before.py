"""Summarize CI events for a release report."""


def latest(events):
    by_job = {}
    for event in events:
        by_job[event["job"]] = event
    return [by_job[job] for job in sorted(by_job)]
