from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def current_settings(settings):
    # Older databases and v1 exports may include obsolete delivery preferences.
    retired = {"notifications_enabled", "quiet_start", "quiet_end", "morning_time", "evening_time"}
    return {key: value for key, value in settings.items() if key not in retired}


def validate_settings(settings):
    if "timezone" in settings:
        try:
            ZoneInfo(settings["timezone"])
        except (TypeError, ValueError, ZoneInfoNotFoundError) as exc:
            raise ValueError("Некорректный часовой пояс") from exc
