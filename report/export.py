import csv


def write_csv(path, totals):
    with open(path, "w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["region", "total"])
        writer.writerows(sorted(totals.items()))
