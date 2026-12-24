from collections import defaultdict


def total_by_region(rows, month):
    totals = defaultdict(int)
    for row in rows:
        if row["date"].startswith(month):
            totals[row["region"]] += row["amount"]
    return dict(totals)
