"""
MCX Commodity Scalping Bot Configuration
========================================
Centralized configuration for instruments, closed-candle timeframes,
MCX IST sessions/holidays/news blackouts, risk limits, and statutory charges.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Tuple


def _load_dotenv_if_present() -> None:
    env_path = Path(__file__).resolve().parent / ".env"
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        os.environ.setdefault(key, val)


_load_dotenv_if_present()


def _env_bool(key: str, default: bool) -> bool:
    raw = os.getenv(key)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


# ============================================================
# 1. SAFETY & MODE SETTINGS
# ============================================================
PAPER_MODE: bool = _env_bool("PAPER_MODE", True)
SIGNAL_ONLY_MODE: bool = True  # Never submit live orders unless explicitly implemented & toggled
DATA_FEED: str = os.getenv("DATA_FEED", "YAHOO_PARITY").upper()  # YAHOO_PARITY | KITE | FYERS | DHAN | CSV

TELEGRAM_ENABLED: bool = _env_bool("TELEGRAM_ENABLED", False)
TELEGRAM_BOT_TOKEN: str = os.getenv("TELEGRAM_BOT_TOKEN", "")
TELEGRAM_CHAT_ID: str = os.getenv("TELEGRAM_CHAT_ID", "")

# Broker API credentials (verify exact broker auth & symbol token format in latest broker docs)
KITE_API_KEY: str = os.getenv("KITE_API_KEY", "")
KITE_ACCESS_TOKEN: str = os.getenv("KITE_ACCESS_TOKEN", "")
FYERS_CLIENT_ID: str = os.getenv("FYERS_CLIENT_ID", "")
FYERS_ACCESS_TOKEN: str = os.getenv("FYERS_ACCESS_TOKEN", "")
DHAN_CLIENT_ID: str = os.getenv("DHAN_CLIENT_ID", "")
DHAN_ACCESS_TOKEN: str = os.getenv("DHAN_ACCESS_TOKEN", "")


# ============================================================
# 2. MCX INDIA INSTRUMENTS (NEAR-MONTH ACTIVE CONTRACTS)
# ============================================================
# IMPORTANT: Verify near-month expiry dates, lot sizes, quote units, and broker-specific
# instrument tokens/trading symbols in MCX circulars & your broker's instrument master.
INSTRUMENTS: Dict[str, dict] = {
    # --- GOLD ---
    "GOLDPETAL": {
        "commodity_group": "GOLD",
        "mcx_symbol": "GOLDPETAL",
        "near_month_contract": "GOLDPETAL26DECFUT",  # VERIFY active near-month symbol
        "expiry_date": "2026-12-31",                 # VERIFY MCX expiry calendar
        "quote_unit": "INR / 1g",
        "lot_size_desc": "1 gram",
        "lot_multiplier": 1.0,    # 1g quoted per 1g -> P&L per 1 tick = Rs 1 * 1
        "tick_size": 1.0,
        "yahoo_proxy": "GC=F",
        "parity_divisor": 31.1034768,  # Troy oz -> 1g
        "india_parity_factor": 1.065,  # Verify landed MCX customs/basis vs COMEX
    },
    "GOLDTEN": {
        "commodity_group": "GOLD",
        "mcx_symbol": "GOLDTEN",
        "near_month_contract": "GOLDTEN26DECFUT",    # VERIFY active near-month symbol
        "expiry_date": "2026-12-31",                 # VERIFY MCX expiry calendar
        "quote_unit": "INR / 10g",
        "lot_size_desc": "10 grams",
        "lot_multiplier": 1.0,    # Quoted per 10g for a 10g lot -> 1x quote unit
        "tick_size": 1.0,
        "yahoo_proxy": "GC=F",
        "parity_divisor": 3.11034768,  # Troy oz -> 10g
        "india_parity_factor": 1.065,
    },
    "GOLDM": {
        "commodity_group": "GOLD",
        "mcx_symbol": "GOLDM",
        "near_month_contract": "GOLDM27JANFUT",      # VERIFY active near-month symbol
        "expiry_date": "2027-01-05",                 # VERIFY MCX expiry calendar
        "quote_unit": "INR / 10g",
        "lot_size_desc": "100 grams",
        "lot_multiplier": 10.0,   # 100g lot quoted per 10g -> 10x quote unit
        "tick_size": 1.0,
        "yahoo_proxy": "GC=F",
        "parity_divisor": 3.11034768,
        "india_parity_factor": 1.065,
    },
    # --- SILVER ---
    "SILVER100": {
        "commodity_group": "SILVER",
        "mcx_symbol": "SILVER100",
        "near_month_contract": "SILVER10026DECFUT",  # VERIFY active near-month symbol
        "expiry_date": "2026-12-31",                 # VERIFY MCX expiry calendar
        "quote_unit": "INR / 10g",
        "lot_size_desc": "100 grams (quoted per 10g)",
        "lot_multiplier": 10.0,   # 100g lot quoted per 10g -> 10x quote unit
        "tick_size": 1.0,
        "yahoo_proxy": "SI=F",
        "parity_divisor": 3.11034768,  # Troy oz -> 10g
        "india_parity_factor": 1.065,
    },
    "SILVERMIC": {
        "commodity_group": "SILVER",
        "mcx_symbol": "SILVERMIC",
        "near_month_contract": "SILVERMIC27FEBFUT",  # VERIFY active near-month symbol
        "expiry_date": "2027-02-26",
        "quote_unit": "INR / 1kg",
        "lot_size_desc": "1 kg",
        "lot_multiplier": 1.0,    # 1kg lot quoted per 1kg
        "tick_size": 1.0,
        "yahoo_proxy": "SI=F",
        "parity_divisor": 0.0311034768,  # Troy oz -> 1kg (1000g / 31.1034768)
        "india_parity_factor": 1.065,
    },
    "SILVERM": {
        "commodity_group": "SILVER",
        "mcx_symbol": "SILVERM",
        "near_month_contract": "SILVERM27FEBFUT",    # VERIFY active near-month symbol
        "expiry_date": "2027-02-26",
        "quote_unit": "INR / 1kg",
        "lot_size_desc": "5 kg",
        "lot_multiplier": 5.0,    # 5kg lot quoted per 1kg -> 5x quote unit
        "tick_size": 1.0,
        "yahoo_proxy": "SI=F",
        "parity_divisor": 0.0311034768,
        "india_parity_factor": 1.065,
    },
    # --- CRUDE OIL ---
    "CRUDEOILM": {
        "commodity_group": "CRUDEOIL",
        "mcx_symbol": "CRUDEOILM",
        "near_month_contract": "CRUDEOILM27JANFUT",  # VERIFY active near-month symbol
        "expiry_date": "2027-01-19",                 # VERIFY MCX expiry calendar
        "quote_unit": "INR / 1 bbl",
        "lot_size_desc": "10 barrels",
        "lot_multiplier": 10.0,   # 10 bbl lot quoted per 1 bbl
        "tick_size": 1.0,
        "yahoo_proxy": "CL=F",
        "parity_divisor": 1.0,
        "india_parity_factor": 1.0,
    },
    "CRUDEOIL": {
        "commodity_group": "CRUDEOIL",
        "mcx_symbol": "CRUDEOIL",
        "near_month_contract": "CRUDEOIL27JANFUT",   # VERIFY active near-month symbol
        "expiry_date": "2027-01-19",
        "quote_unit": "INR / 1 bbl",
        "lot_size_desc": "100 barrels",
        "lot_multiplier": 100.0,  # 100 bbl lot quoted per 1 bbl
        "tick_size": 1.0,
        "yahoo_proxy": "CL=F",
        "parity_divisor": 1.0,
        "india_parity_factor": 1.0,
    },
}

# Active contracts to scan in live/paper mode
ACTIVE_SYMBOLS: List[str] = ["GOLDPETAL", "SILVER100", "CRUDEOILM"]
ROLLOVER_WARNING_TRADING_DAYS: int = 5


# ============================================================
# 3. TIMEFRAMES & STRATEGY PARAMETERS
# ============================================================
EXEC_TIMEFRAME: str = "15m"     # 15m to 1h scalping execution (supports "15m", "30m", "1h", "5m", "3m")
HTF_TIMEFRAME: str = "1h"       # 1-hour higher-timeframe trend bias filter
POLL_INTERVAL_SECONDS: int = 5  # Poll cadence; signals STILL only evaluate on closed candles

EMA_FAST: int = 9
EMA_MID: int = 21
EMA_TREND: int = 200
HTF_EMA_PERIOD: int = 21        # 15m 21 EMA (configurable to 200)
RSI_PERIOD: int = 14
RSI_OVERBOUGHT: float = 75.0
RSI_OVERSOLD: float = 25.0
ATR_PERIOD: int = 14
VOL_SMA_PERIOD: int = 20

SL_ATR_MULT: float = 1.5
TP_ATR_MULT: float = 2.0
ENABLE_1R_TRAILING_STOP: bool = True
ALLOW_PULLBACK_ENTRY: bool = True


# ============================================================
# 4. MCX SESSION, DEAD-ZONE & NEWS FILTERS (Asia/Kolkata)
# ============================================================
TIMEZONE: str = "Asia/Kolkata"

# Winter (non-US DST) ranges; outside these dates defaults to Summer (US DST)
WINTER_DATE_RANGES: List[Tuple[str, str]] = [
    ("2025-11-02", "2026-03-08"),
    ("2026-11-01", "2027-03-14"),
]

WINTER_SESSION_START: str = "09:00"
WINTER_SESSION_END: str = "23:55"
SUMMER_SESSION_START: str = "09:00"
SUMMER_SESSION_END: str = "23:30"

ACTIVE_ENTRY_WINDOWS: List[Tuple[str, str]] = [
    ("09:15", "11:15"),
    ("17:00", "22:45"),
]
DEAD_ZONE_WINDOWS: List[Tuple[str, str]] = [
    ("11:30", "16:00"),
]
HARD_EXIT_TIME_IST: str = "23:15"

# MCX Evening-Only Holiday Dates (YYYY-MM-DD): market opens at 17:00 IST
EVENING_ONLY_HOLIDAY_DATES: List[str] = [
    # Example: "2026-11-08",
]
EVENING_ONLY_SESSION_START: str = "17:00"

# Full MCX Closed Holiday Dates (YYYY-MM-DD)
FULL_HOLIDAY_DATES: List[str] = []

# News Blackout Schedule (pause new entries 10 min before and after)
NEWS_BLACKOUT_BUFFER_MINUTES: int = 10
# Explicit ISO timestamps in IST ("YYYY-MM-DD HH:MM") for US CPI / NFP / FOMC / holiday-shifted EIA
EXPLICIT_NEWS_BLACKOUTS_IST: List[dict] = [
    # {"label": "US CPI", "time_ist": "2027-01-13 19:00", "symbols": ["ALL"]},
    # {"label": "US NFP", "time_ist": "2027-01-08 19:00", "symbols": ["ALL"]},
]
# Recurring US Equity Open & Weekly Wednesday EIA Crude Inventory (IST times shift by 1h in US DST)
ENABLE_RECURRING_US_OPEN_BLACKOUT: bool = True
US_EQUITY_OPEN_WINTER_IST: str = "20:00"   # 09:30 ET in EST (winter)
US_EQUITY_OPEN_SUMMER_IST: str = "19:00"   # 09:30 ET in EDT (summer)

ENABLE_RECURRING_EIA_BLACKOUT: bool = True
EIA_INVENTORY_WINTER_IST: str = "21:00"    # Wednesday 10:30 ET in EST (winter)
EIA_INVENTORY_SUMMER_IST: str = "20:00"    # Wednesday 10:30 ET in EDT (summer)


# ============================================================
# 5. RISK MANAGEMENT & MCX STATUTORY CHARGES
# ============================================================
@dataclass(frozen=True)
class RiskConfig:
    capital_inr: float = float(os.getenv("CAPITAL_INR", "200000"))
    max_risk_per_trade_pct: float = float(os.getenv("MAX_RISK_PER_TRADE_PCT", "0.01"))
    max_trades_per_day: int = int(os.getenv("MAX_TRADES_PER_DAY", "5"))
    max_daily_loss_pct: float = float(os.getenv("MAX_DAILY_LOSS_PCT", "0.02"))
    consecutive_loss_limit: int = int(os.getenv("CONSECUTIVE_LOSS_LIMIT", "2"))
    loss_cooldown_minutes: int = int(os.getenv("LOSS_COOLDOWN_MINUTES", "30"))
    allow_min_one_lot_if_over_risk: bool = False  # Strict safety: skip trade if 1 lot > 1% risk budget


@dataclass(frozen=True)
class CostConfig:
    slippage_ticks_per_side: float = 1.5         # 1-2 ticks per side
    ctt_sell_rate: float = 0.0001                # 0.01% on sell side (non-agri futures)
    mcx_exchange_txn_rate: float = 0.000021      # 0.0021% both sides (verify latest MCX slab)
    stamp_duty_buy_rate: float = 0.00002         # 0.002% on buy side
    sebi_turnover_rate: float = 0.000001         # INR 10 per crore (0.0001%) both sides
    brokerage_flat_per_order: float = 20.0       # INR 20 per executed order
    brokerage_pct_cap: float = 0.0003            # OR 0.03%, whichever is lower
    gst_rate: float = 0.18                       # 18% on (brokerage + exchange txn + SEBI fee)


RISK_CONFIG = RiskConfig()
COST_CONFIG = CostConfig()

# Optional Macro Context Filter (display-only unless toggled to True)
ENABLE_MACRO_CONTEXT: bool = True
REQUIRE_MACRO_ALIGNMENT: bool = False

LOG_DIR: Path = Path(__file__).resolve().parent / "logs"
DATA_DIR: Path = Path(__file__).resolve().parent / "data"
