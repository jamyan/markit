"""Pure calendar arithmetic for recurring tasks.

An anchor represents the first occurrence and consumes one count. Calendar
series keep their original anchor even when an occurrence is rescheduled.
Completion-based series use the local completion date as their next anchor;
their persisted occurrence count is managed by the caller.
"""

from calendar import monthrange
from collections.abc import Iterator
from datetime import date
from typing import Any


FREQUENCIES = {"daily", "weekdays", "weekends", "weekly", "monthly", "yearly", "custom"}
MODES = {"schedule", "completion"}


def _date_value(value: Any, field: str) -> date:
    try:
        if not isinstance(value, str):
            raise ValueError
        result = date.fromisoformat(value)
        if result.isoformat() != value:
            raise ValueError
        return result
    except ValueError as exc:
        raise ValueError(f"{field}: expected YYYY-MM-DD") from exc


def normalize_rule(rule: dict[str, Any]) -> dict[str, Any]:
    """Validate an API rule and return its canonical JSON-compatible form."""
    if not isinstance(rule, dict):
        raise ValueError("Expected an object for the recurrence rule")
    unknown = rule.keys() - {"frequency", "mode", "interval", "weekdays", "month_day", "ordinal", "dates", "until", "count"}
    if unknown:
        raise ValueError(f"Unexpected recurrence field: {sorted(unknown)[0]}")

    frequency = rule.get("frequency")
    mode = rule.get("mode", "schedule")
    interval = rule.get("interval", 1)
    if not isinstance(frequency, str) or frequency not in FREQUENCIES:
        raise ValueError("frequency: unsupported value")
    if not isinstance(mode, str) or mode not in MODES:
        raise ValueError("mode: unsupported value")
    if type(interval) is not int or interval < 1:
        raise ValueError("interval: expected a positive integer")
    result = {"frequency": frequency, "mode": mode, "interval": interval}

    weekdays = rule.get("weekdays")
    if weekdays is not None:
        if (
            frequency not in {"weekly", "monthly"}
            or not isinstance(weekdays, list)
            or not weekdays
            or any(type(day) is not int or not 0 <= day <= 6 for day in weekdays)
        ):
            raise ValueError("weekdays: expected a list of weekdays from 0 to 6")
        weekdays = sorted(set(weekdays))
        result["weekdays"] = weekdays

    month_day = rule.get("month_day")
    ordinal = rule.get("ordinal")
    if month_day is not None:
        if (
            frequency != "monthly"
            or type(month_day) is not int
            or month_day != -1 and not 1 <= month_day <= 31
            or ordinal is not None
        ):
            raise ValueError("month_day: expected -1 or a day from 1 to 31")
        result["month_day"] = month_day
    if ordinal is not None:
        if (
            frequency != "monthly"
            or type(ordinal) is not int
            or ordinal != -1 and not 1 <= ordinal <= 5
            or weekdays is None
            or len(weekdays) != 1
        ):
            raise ValueError("ordinal: expected -1 or an ordinal from 1 to 5 with one weekday")
        result["ordinal"] = ordinal
    if frequency == "monthly" and weekdays is not None and ordinal is None:
        raise ValueError("weekdays: monthly rules require an ordinal")

    dates = rule.get("dates")
    if frequency == "custom":
        if not isinstance(dates, list) or not dates or interval != 1 or mode != "schedule":
            raise ValueError("custom: expected explicit dates with schedule mode and interval 1")
        result["dates"] = sorted({_date_value(value, "dates").isoformat() for value in dates})
    elif dates is not None:
        raise ValueError("dates: expected custom frequency")

    until = rule.get("until")
    if until is not None:
        result["until"] = _date_value(until, "until").isoformat()
    count = rule.get("count")
    if count is not None:
        if type(count) is not int or count < 1:
            raise ValueError("count: expected a positive integer")
        result["count"] = count
    return result


def _weekly_dates(anchor: date, start: date, interval: int, weekdays: list[int]) -> Iterator[date]:
    week_start = anchor.toordinal() - anchor.weekday()
    step = interval * 7
    start_week = week_start + ((start.toordinal() - week_start) // step) * step
    for week in range(start_week, date.max.toordinal() + 1, step):
        for weekday in weekdays:
            day = week + weekday
            if start.toordinal() <= day <= date.max.toordinal():
                yield date.fromordinal(day)


def _monthly_dates(anchor: date, start: date, step: int, rule: dict[str, Any]) -> Iterator[date]:
    anchor_month = (anchor.year - 1) * 12 + anchor.month - 1
    requested_month = (start.year - 1) * 12 + start.month - 1
    start_month = anchor_month + ((requested_month - anchor_month) // step) * step
    for index in range(start_month, date.max.year * 12, step):
        year, month = divmod(index, 12)
        year += 1
        month += 1
        first_weekday, last_day = monthrange(year, month)
        if "ordinal" in rule:
            weekday = rule["weekdays"][0]
            ordinal = rule["ordinal"]
            if ordinal == -1:
                day = last_day - (first_weekday + last_day - 1 - weekday) % 7
            else:
                day = 1 + (weekday - first_weekday) % 7 + (ordinal - 1) * 7
                if day > last_day:
                    continue
        else:
            month_day = rule.get("month_day", anchor.day)
            day = last_day if month_day == -1 else min(month_day, last_day)
        candidate = date(year, month, day)
        if candidate >= start:
            yield candidate


def _following_dates(anchor: date, start: date, rule: dict[str, Any]) -> Iterator[date]:
    frequency = rule["frequency"]
    interval = rule["interval"]
    if frequency == "daily":
        anchor_day = anchor.toordinal()
        offset = (start.toordinal() - anchor_day + interval - 1) // interval
        for day in range(anchor_day + offset * interval, date.max.toordinal() + 1, interval):
            yield date.fromordinal(day)
    elif frequency in {"weekly", "weekdays", "weekends"}:
        defaults = {"weekly": [anchor.weekday()], "weekdays": [0, 1, 2, 3, 4], "weekends": [5, 6]}
        yield from _weekly_dates(anchor, start, interval, rule.get("weekdays", defaults[frequency]))
    elif frequency in {"monthly", "yearly"}:
        step = interval * 12 if frequency == "yearly" else interval
        yield from _monthly_dates(anchor, start, step, rule)
    else:
        for value in rule["dates"]:
            candidate = date.fromisoformat(value)
            if candidate >= start:
                yield candidate


def next_date(anchor: date, after: date, rule: dict[str, Any]) -> date | None:
    """Return the earliest occurrence strictly after after, if one remains."""
    rule = normalize_rule(rule)
    until = date.fromisoformat(rule["until"]) if "until" in rule else date.max
    count = rule.get("count")
    if anchor > until or after >= until:
        return None
    if anchor > after:
        return anchor

    # A finite count requires examining previous occurrences. Without a count,
    # seek directly to the relevant calendar interval.
    start_day = anchor.toordinal() + 1 if count is not None else after.toordinal() + 1
    for index, candidate in enumerate(_following_dates(anchor, date.fromordinal(start_day), rule), start=2):
        if candidate > until or count is not None and index > count:
            return None
        if candidate > after:
            return candidate
    return None
