from datetime import time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def validate_settings(settings):
    if "timezone" in settings:
        try:
            ZoneInfo(settings["timezone"])
        except (TypeError, ValueError, ZoneInfoNotFoundError) as exc:
            raise ValueError("Некорректный часовой пояс") from exc
    for key in ("quiet_start", "quiet_end", "evening_time", "morning_time"):
        value = settings.get(key)
        if value is None or value == "":
            continue
        try:
            parsed = time.fromisoformat(value)
        except (TypeError, ValueError) as exc:
            raise ValueError("Некорректное время") from exc
        if parsed.tzinfo is not None:
            raise ValueError("Укажите местное время без часового смещения")
