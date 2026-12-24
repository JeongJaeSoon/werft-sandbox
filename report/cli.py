import argparse

from . import config
from .dates import period, report_date
from .load import load_sales
from .summary import total_by_region


def main(argv=None):
    parser = argparse.ArgumentParser(prog="report")
    parser.add_argument("--month", required=True, help="YYYY-MM")
    parser.add_argument("--days", type=int, default=config.DEFAULT_PERIOD_DAYS)
    args = parser.parse_args(argv)

    year, month = map(int, args.month.split("-"))
    start, end = period(report_date(year, month), args.days)
    print(f"Report {end.isoformat()} ({start.isoformat()} to {end.isoformat()})")
    for region, total in sorted(total_by_region(load_sales(config.DATA_DIR), args.month).items()):
        print(f"{region:10} {total:>12,} {config.CURRENCY}")


if __name__ == "__main__":
    main()
