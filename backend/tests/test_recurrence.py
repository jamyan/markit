import unittest
from datetime import date

from markit.recurrence import next_date, normalize_rule


class RecurrenceTests(unittest.TestCase):
    def test_month_end_clamps_without_drift(self):
        rule = {"frequency": "monthly"}
        anchor = date(2024, 1, 31)
        self.assertEqual(next_date(anchor, anchor, rule), date(2024, 2, 29))
        self.assertEqual(next_date(anchor, date(2024, 2, 29), rule), date(2024, 3, 31))

    def test_yearly_remembers_leap_day(self):
        rule = {"frequency": "yearly"}
        anchor = date(2024, 2, 29)
        self.assertEqual(next_date(anchor, anchor, rule), date(2025, 2, 28))
        self.assertEqual(next_date(anchor, date(2027, 2, 28), rule), date(2028, 2, 29))

    def test_selected_days_of_alternate_weeks(self):
        rule = {"frequency": "weekly", "interval": 2, "weekdays": [0, 4]}
        anchor = date(2026, 1, 7)
        self.assertEqual(next_date(anchor, anchor, rule), date(2026, 1, 9))
        self.assertEqual(next_date(anchor, date(2026, 1, 9), rule), date(2026, 1, 19))

    def test_business_days_and_weekends(self):
        friday = date(2026, 1, 9)
        self.assertEqual(next_date(friday, friday, {"frequency": "weekdays"}), date(2026, 1, 12))
        self.assertEqual(next_date(friday, friday, {"frequency": "weekends"}), date(2026, 1, 10))

    def test_monthly_last_day_and_last_friday(self):
        anchor = date(2026, 1, 1)
        self.assertEqual(next_date(anchor, anchor, {"frequency": "monthly", "month_day": -1}), date(2026, 1, 31))
        rule = {"frequency": "monthly", "ordinal": -1, "weekdays": [4]}
        self.assertEqual(next_date(anchor, anchor, rule), date(2026, 1, 30))

    def test_monthly_fifth_weekday_skips_missing_months(self):
        anchor = date(2026, 1, 1)
        rule = {"frequency": "monthly", "ordinal": 5, "weekdays": [0]}
        self.assertEqual(next_date(anchor, anchor, rule), date(2026, 3, 30))

    def test_count_and_until_include_boundaries(self):
        anchor = date(2026, 1, 1)
        rule = {"frequency": "daily", "interval": 2, "count": 2, "until": "2026-01-03"}
        self.assertEqual(next_date(anchor, anchor, rule), date(2026, 1, 3))
        self.assertIsNone(next_date(anchor, date(2026, 1, 3), rule))

    def test_custom_dates_are_sorted_and_unique(self):
        anchor = date(2026, 1, 1)
        rule = {"frequency": "custom", "dates": ["2026-03-01", "2026-02-01", "2026-02-01"], "count": 2}
        self.assertEqual(next_date(anchor, anchor, rule), date(2026, 2, 1))
        self.assertIsNone(next_date(anchor, date(2026, 2, 1), rule))

    def test_far_future_with_large_intervals(self):
        anchor = date(2000, 1, 1)
        self.assertEqual(next_date(anchor, date(9998, 1, 1), {"frequency": "daily", "interval": 2}), date(9998, 1, 3))
        self.assertIsNone(next_date(anchor, date(9999, 1, 1), {"frequency": "yearly", "interval": 9000}))

    def test_validation(self):
        for rule in (
            {"frequency": "daily", "interval": 0},
            {"frequency": "weekly", "weekdays": [7]},
            {"frequency": "monthly", "ordinal": 2},
            {"frequency": "monthly", "month_day": -2},
            {"frequency": "custom", "dates": []},
            {"frequency": "yearly", "until": "2026-02-30"},
            {"frequency": "daily", "count": True},
        ):
            with self.subTest(rule=rule):
                with self.assertRaises(ValueError):
                    normalize_rule(rule)
