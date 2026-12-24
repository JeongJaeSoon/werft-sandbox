from report.summary import total_by_region


def test_totals_only_the_asked_month():
    rows = [
        {"date": "2026-11-01", "region": "seoul", "amount": 10},
        {"date": "2026-10-01", "region": "seoul", "amount": 5},
    ]
    assert total_by_region(rows, "2026-11") == {"seoul": 10}
