import csv
from pathlib import Path


def load_sales(data_dir):
    rows = []
    for path in sorted(Path(data_dir).glob("sales-*.csv")):
        with path.open(newline="", encoding="utf-8") as handle:
            for row in csv.DictReader(handle):
                row["amount"] = int(row["amount"])
                rows.append(row)
    return rows
