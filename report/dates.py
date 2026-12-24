from datetime import date, timedelta


def report_date(year, month):
    """Last day of the reported month."""
    return date(year, month, 1) + timedelta(days=31)


def period(end, days):
    return end - timedelta(days=days - 1), end
