from datetime import date

from report.dates import period, report_date


def test_report_date_is_the_last_day_of_the_month():
    assert report_date(2026, 11) == date(2026, 11, 30)


def test_period_counts_both_ends():
    assert period(date(2026, 11, 30), 7) == (date(2026, 11, 24), date(2026, 11, 30))
