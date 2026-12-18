"""
MCX Session, Dead-Zone, Holiday, News Blackout & Rollover Calendar (Asia/Kolkata IST)
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Optional, Tuple
from zoneinfo import ZoneInfo

import config

IST = ZoneInfo(config.TIMEZONE)


def to_ist(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=IST)
    return dt.astimezone(IST)


def _parse_hhmm(hhmm: str) -> time:
    hh, mm = hhmm.split(":")
    return time(int(hh), int(mm))


def is_winter_session(d: date) -> bool:
    ds = d.isoformat()
    for start_str, end_str in config.WINTER_DATE_RANGES:
        if start_str <= ds <= end_str:
            return True
    return False


def get_session_bounds(d: date) -> Optional[Tuple[datetime, datetime]]:
    """
    Returns (session_start_ist, session_end_ist) for a date,
    or None if weekend / full MCX holiday.
    Handles evening-only holiday sessions opening at 17:00 IST.
    """
    if d.weekday() >= 5:  # Saturday / Sunday
        return None
    ds = d.isoformat()
    if ds in config.FULL_HOLIDAY_DATES:
        return None

    winter = is_winter_session(d)
    end_hhmm = config.WINTER_SESSION_END if winter else config.SUMMER_SESSION_END
    if ds in config.EVENING_ONLY_HOLIDAY_DATES:
        start_hhmm = config.EVENING_ONLY_SESSION_START
    else:
        start_hhmm = config.WINTER_SESSION_START if winter else config.SUMMER_SESSION_START

    start_dt = datetime.combine(d, _parse_hhmm(start_hhmm), tzinfo=IST)
    end_dt = datetime.combine(d, _parse_hhmm(end_hhmm), tzinfo=IST)
    return start_dt, end_dt


def _in_hhmm_windows(t: time, windows: list[tuple[str, str]]) -> bool:
    for start_s, end_s in windows:
        if _parse_hhmm(start_s) <= t <= _parse_hhmm(end_s):
            return True
    return False


def active_news_blackout(bar_close_ist: datetime, symbol: str) -> Optional[str]:
    """
    Returns blackout label if `bar_close_ist` falls within +/- NEWS_BLACKOUT_BUFFER_MINUTES
    of any configured macro/EIA/US-open release, else None.
    """
    dt = to_ist(bar_close_ist)
    buf = timedelta(minutes=config.NEWS_BLACKOUT_BUFFER_MINUTES)
    d = dt.date()
    winter = is_winter_session(d)

    # 1. Explicit date-time releases (US CPI, NFP, FOMC, holiday-shifted EIA)
    for event in config.EXPLICIT_NEWS_BLACKOUTS_IST:
        ev_symbols = event.get("symbols", ["ALL"])
        if "ALL" not in ev_symbols and symbol not in ev_symbols:
            continue
        ev_dt = datetime.strptime(event["time_ist"], "%Y-%m-%d %H:%M").replace(tzinfo=IST)
        if ev_dt - buf <= dt <= ev_dt + buf:
            return event.get("label", "Scheduled News Blackout")

    # 2. Recurring US Equity Open
    if config.ENABLE_RECURRING_US_OPEN_BLACKOUT and d.weekday() < 5:
        open_hhmm = config.US_EQUITY_OPEN_WINTER_IST if winter else config.US_EQUITY_OPEN_SUMMER_IST
        open_dt = datetime.combine(d, _parse_hhmm(open_hhmm), tzinfo=IST)
        if open_dt - buf <= dt <= open_dt + buf:
            return "US Equity Open Blackout"

    # 3. Recurring Weekly Wednesday US EIA Crude Oil Inventory
    if config.ENABLE_RECURRING_EIA_BLACKOUT and d.weekday() == 2:
        eia_hhmm = config.EIA_INVENTORY_WINTER_IST if winter else config.EIA_INVENTORY_SUMMER_IST
        eia_dt = datetime.combine(d, _parse_hhmm(eia_hhmm), tzinfo=IST)
        if eia_dt - buf <= dt <= eia_dt + buf:
            return "US EIA Inventory Blackout"

    return None


def is_hard_exit_time(bar_close_ist: datetime) -> bool:
    dt = to_ist(bar_close_ist)
    return dt.time() >= _parse_hhmm(config.HARD_EXIT_TIME_IST)


def can_open_new_entry(bar_close_ist: datetime, symbol: str) -> Tuple[bool, str]:
    """
    Validates MCX session open, active scalping windows, dead-zone pause,
    hard exit cutoff, and news blackouts.
    """
    dt = to_ist(bar_close_ist)
    bounds = get_session_bounds(dt.date())
    if bounds is None:
        return False, "MCX market closed (weekend/holiday)"

    sess_start, sess_end = bounds
    if not (sess_start <= dt <= sess_end):
        return False, "Outside MCX session hours"

    t = dt.time()
    if t >= _parse_hhmm(config.HARD_EXIT_TIME_IST):
        return False, f"Past hard intraday exit ({config.HARD_EXIT_TIME_IST} IST)"

    if _in_hhmm_windows(t, config.DEAD_ZONE_WINDOWS):
        return False, "Inside MCX dead-zone pause (11:30-16:00 IST)"

    if not _in_hhmm_windows(t, config.ACTIVE_ENTRY_WINDOWS):
        return False, "Outside active entry windows"

    blackout = active_news_blackout(dt, symbol)
    if blackout:
        return False, f"Paused for {blackout}"

    return True, "OK"


def trading_days_until_expiry(expiry_iso: str, as_of_date: date) -> int:
    expiry = date.fromisoformat(expiry_iso)
    if expiry < as_of_date:
        return -1
    if expiry == as_of_date:
        return 0
    count = 0
    cur = as_of_date
    while cur < expiry:
        cur += timedelta(days=1)
        if cur.weekday() < 5 and cur.isoformat() not in config.FULL_HOLIDAY_DATES:
            count += 1
    return count


_MONTH_ABBR = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")


def _last_weekday_of_month(year: int, month: int) -> date:
    if month == 12:
        d = date(year + 1, 1, 1) - timedelta(days=1)
    else:
        d = date(year, month + 1, 1) - timedelta(days=1)
    while d.weekday() >= 5 or d.isoformat() in config.FULL_HOLIDAY_DATES:
        d -= timedelta(days=1)
    return d


def get_dynamic_gold_petal_contracts(as_of_date: date) -> dict:
    """
    Dynamically resolves Gold Petal Current, Next, and Upcoming contract months
    relative to `as_of_date`, rolling automatically when a new month starts or
    after the current month's final trading-day expiry passes.
    """
    cur_expiry = _last_weekday_of_month(as_of_date.year, as_of_date.month)
    base_offset = 1 if as_of_date > cur_expiry else 0
    out = {}
    for key, offset in (("current", base_offset), ("next", base_offset + 1), ("upcoming", base_offset + 2)):
        total_months = (as_of_date.year * 12 + (as_of_date.month - 1)) + offset
        yr = total_months // 12
        mo = (total_months % 12) + 1
        exp = _last_weekday_of_month(yr, mo)
        code = f"GOLDPETAL{str(yr)[-2:]}{_MONTH_ABBR[mo - 1]}FUT"
        out[key] = {"contract": code, "expiry_date": exp.isoformat()}
    return out


def check_rollover_warning(symbol: str, as_of_date: date) -> Optional[str]:
    spec = config.INSTRUMENTS.get(symbol)
    if not spec:
        return None
    contract_name = spec.get("near_month_contract", symbol)
    expiry_iso = spec.get("expiry_date")
    if symbol == "GOLDPETAL" and spec.get("auto_roll_monthly", True):
        dyn = get_dynamic_gold_petal_contracts(as_of_date)["current"]
        contract_name = dyn["contract"]
        expiry_iso = dyn["expiry_date"]
    if not expiry_iso:
        return None
    days_left = trading_days_until_expiry(expiry_iso, as_of_date)
    if days_left < 0:
        return f"CONTRACT EXPIRED ({contract_name} ended {expiry_iso}) - update config!"
    if days_left <= config.ROLLOVER_WARNING_TRADING_DAYS:
        return (
            f"ROLLOVER WARNING: {contract_name} expires in "
            f"{days_left} trading day(s) ({expiry_iso}). Consider rolling to next month."
        )
    return None
