"""Moscow business hours for background notifications."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

MOSCOW = ZoneInfo('Europe/Moscow')


def seconds_until_delivery(now):
    current = datetime.fromtimestamp(now, MOSCOW)
    opening = current.replace(hour=8, minute=0, second=0, microsecond=0)
    if current.hour >= 20:
        opening += timedelta(days=1)
    elif current.hour >= 8:
        return 0
    return opening.timestamp() - now


def delivery_cutoff(now):
    """Retry night arrivals during the first hour of the delivery window."""
    current = datetime.fromtimestamp(now, MOSCOW)
    if current.hour == 8:
        return int((current - timedelta(days=1)).replace(
            hour=20, minute=0, second=0, microsecond=0).timestamp())
    return now - 900
