"""Summarize CI events for a release report."""


def latest(events):
    by_job = {}
    for event in events:
        job = event["job"]
        if job not in by_job or int(event["attempt"]) > int(by_job[job]["attempt"]):
            by_job[job] = event
    return [by_job[job] for job in sorted(by_job)]
