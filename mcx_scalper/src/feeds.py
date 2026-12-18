"""
Market Data Feeds for MCX Commodity Scalping Bot
================================================
Provides:
  1. YahooParityFeed: Live/historical 5m & 15m data (plus 3m resampling) converted
     to MCX INR parity for GOLDPETAL, GOLDM, GOLDTEN, SILVER100, SILVERMIC,
     SILVERM, CRUDEOIL, CRUDEOILM.
  2. CsvCandleFeed: Load exported MCX OHLCV CSV files for realistic cost-aware backtesting.
  3. Broker Feed Adapters (Kite / FYERS v3 / DhanHQ): Explicitly structured stubs
     flagging exact parameters & SDK methods to verify in official broker docs
     before live order execution (no invented endpoints).
"""

from __future__ import annotations

import csv
import json
import logging
import urllib.parse
import urllib.request
from abc import ABC, abstractmethod
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Tuple

import config
from src.indicators import resample_candles
from src.models import Candle
from src.session import IST, to_ist

logger = logging.getLogger("mcx_scalper.feeds")


class BaseMarketFeed(ABC):
    @abstractmethod
    def fetch_candles(
        self,
        symbol: str,
        timeframe: str,
        lookback_days: int = 5,
    ) -> List[Candle]:
        raise NotImplementedError


def _fetch_yahoo_raw(
    yahoo_symbol: str,
    range_str: str = "5d",
    interval: str = "5m",
    timeout: int = 8,
) -> Tuple[List[Candle], float]:
    encoded = urllib.parse.quote(yahoo_symbol, safe="")
    url = (
        f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}"
        f"?range={range_str}&interval={interval}&includePrePost=true"
    )
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 MCXScalperBot/1.0",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        payload = json.loads(resp.read().decode("utf-8"))

    result = (payload.get("chart", {}).get("result") or [None])[0]
    if not result:
        raise RuntimeError(f"Empty Yahoo response for {yahoo_symbol}")

    meta = result.get("meta", {})
    timestamps = result.get("timestamp") or []
    quote = (result.get("indicators", {}).get("quote") or [{}])[0]
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    candles: List[Candle] = []
    for i, ts in enumerate(timestamps):
        o = opens[i] if i < len(opens) else None
        h = highs[i] if i < len(highs) else None
        l = lows[i] if i < len(lows) else None
        c = closes[i] if i < len(closes) else None
        v = volumes[i] if i < len(volumes) else 0
        if None in (o, h, l, c):
            continue
        dt_ist = datetime.fromtimestamp(ts, tz=IST)
        candles.append(
            Candle(
                timestamp=dt_ist,
                open=float(o),
                high=float(h),
                low=float(l),
                close=float(c),
                volume=float(v or 0.0),
            )
        )

    live_price = float(meta.get("regularMarketPrice") or (candles[-1].close if candles else 0.0))
    return candles, live_price


class YahooParityFeed(BaseMarketFeed):
    """
    Fetches international futures (GC=F, SI=F, CL=F) + USD/INR (INR=X) and converts
    OHLC prices into MCX INR quote units using config.INSTRUMENTS parity settings.
    NOTE: For real-money live trading on MCX, replace with your broker's native MCX
    intraday tick/candle feed (Kite/FYERS/Dhan) so orderbook & exchange volume match MCX directly.
    """

    def __init__(self) -> None:
        self._fx_cache: Tuple[float, float] = (0.0, 85.0)  # (epoch, usd_inr)

    def get_usd_inr(self) -> float:
        now_ts = datetime.now().timestamp()
        if now_ts - self._fx_cache[0] < 60:
            return self._fx_cache[1]
        try:
            _, fx = _fetch_yahoo_raw("INR=X", range_str="1d", interval="5m")
            if fx > 0:
                self._fx_cache = (now_ts, fx)
                return fx
        except Exception as exc:
            logger.warning("Failed to refresh INR=X (%s); using %.2f", exc, self._fx_cache[1])
        return self._fx_cache[1]

    def fetch_candles(
        self,
        symbol: str,
        timeframe: str = "5m",
        lookback_days: int = 5,
    ) -> List[Candle]:
        spec = config.INSTRUMENTS[symbol]
        yahoo_sym = spec["yahoo_proxy"]
        tf = timeframe.strip().lower()
        # Yahoo supports 1m (up to 7d), 5m/15m/30m/1h (up to 59d).
        if tf == "3m":
            raw_interval = "1m"
            range_str = f"{min(lookback_days, 7)}d"
        elif tf in {"5m", "15m", "30m", "1h"}:
            raw_interval = tf
            range_str = f"{min(lookback_days, 59)}d"
        else:
            raise ValueError(f"Unsupported timeframe for YahooParityFeed: {timeframe}")

        raw_candles, _ = _fetch_yahoo_raw(yahoo_sym, range_str=range_str, interval=raw_interval)
        usd_inr = self.get_usd_inr()
        factor = (usd_inr * spec["india_parity_factor"]) / spec["parity_divisor"]

        converted = [
            Candle(
                timestamp=c.timestamp,
                open=round(c.open * factor, 2),
                high=round(c.high * factor, 2),
                low=round(c.low * factor, 2),
                close=round(c.close * factor, 2),
                volume=c.volume,
            )
            for c in raw_candles
        ]
        if tf == "3m":
            return resample_candles(converted, 3)
        return converted


class CsvCandleFeed(BaseMarketFeed):
    """
    Loads historical MCX OHLCV candles from CSV.
    Expected columns: timestamp,open,high,low,close,volume (timestamp in ISO or 'YYYY-MM-DD HH:MM:SS').
    """

    def __init__(self, csv_paths: Dict[str, Path]) -> None:
        self.csv_paths = csv_paths

    def fetch_candles(
        self,
        symbol: str,
        timeframe: str = "5m",
        lookback_days: int = 30,
    ) -> List[Candle]:
        path = self.csv_paths[symbol]
        candles: List[Candle] = []
        with path.open("r", encoding="utf-8", newline="") as f:
            reader = csv.DictReader(f)
            for row in reader:
                dt = datetime.fromisoformat(row["timestamp"].strip())
                candles.append(
                    Candle(
                        timestamp=to_ist(dt),
                        open=float(row["open"]),
                        high=float(row["high"]),
                        low=float(row["low"]),
                        close=float(row["close"]),
                        volume=float(row.get("volume") or 0.0),
                    )
                )
        candles.sort(key=lambda c: c.timestamp)
        if timeframe.strip().lower() in {"15m", "1h"}:
            return resample_candles(candles, 60 if timeframe.strip().lower() == "1h" else 15)
        return candles


# ============================================================
# BROKER ADAPTER STUBS (DO NOT INVENT UNSUPPORTED ENDPOINTS)
# ============================================================
class KiteConnectFeed(BaseMarketFeed):
    """
    Zerodha Kite Connect MCX Feed Adapter (Requires `kiteconnect` SDK).
    VERIFY IN LATEST KITE DOCS BEFORE ENABLING:
      1. Exact `instrument_token` lookup from `kite.instruments("MCX")` for `near_month_contract`.
      2. Exact interval strings accepted by `kite.historical_data(...)` ("3minute", "5minute", "15minute").
      3. Historical intraday candle rate limits & lookback limits per request.
    """

    def __init__(self) -> None:
        if not (config.KITE_API_KEY and config.KITE_ACCESS_TOKEN):
            raise RuntimeError("Set KITE_API_KEY and KITE_ACCESS_TOKEN in .env first.")

    def fetch_candles(self, symbol: str, timeframe: str, lookback_days: int = 5) -> List[Candle]:
        raise NotImplementedError(
            "KiteConnectFeed is a verified-parameter stub: install `kiteconnect`, resolve "
            "MCX `instrument_token` via `kite.instruments('MCX')`, and verify "
            "`kite.historical_data()` interval/date-window parameters against latest Kite docs."
        )


class FyersV3Feed(BaseMarketFeed):
    """
    FYERS API v3 MCX Feed Adapter (Requires `fyers-apiv3` SDK).
    VERIFY IN LATEST FYERS API v3 DOCS BEFORE ENABLING:
      1. Exact MCX symbol format (e.g. `MCX:CRUDEOILM27JANFUT` from FYERS symbol master CSV).
      2. Exact `resolution` codes ("3", "5", "15") and `range_from`/`range_to` epoch format on `fyers.history(data=...)`.
    """

    def __init__(self) -> None:
        if not (config.FYERS_CLIENT_ID and config.FYERS_ACCESS_TOKEN):
            raise RuntimeError("Set FYERS_CLIENT_ID and FYERS_ACCESS_TOKEN in .env first.")

    def fetch_candles(self, symbol: str, timeframe: str, lookback_days: int = 5) -> List[Candle]:
        raise NotImplementedError(
            "FyersV3Feed is a verified-parameter stub: install `fyers-apiv3`, map MCX symbol "
            "via FYERS MCX symbol master, and verify `fyers.history()` parameters in latest FYERS docs."
        )


class DhanHQFeed(BaseMarketFeed):
    """
    DhanHQ v2 MCX Feed Adapter (Requires `dhanhq` SDK).
    VERIFY IN LATEST DHANHQ DOCS BEFORE ENABLING:
      1. Exact `security_id` from Dhan scrip master CSV for `MCX_COMM` / `FUTCOM`.
      2. Exact endpoint/method parameters for intraday historical minute data (`intraday_minute_data`).
    """

    def __init__(self) -> None:
        if not (config.DHAN_CLIENT_ID and config.DHAN_ACCESS_TOKEN):
            raise RuntimeError("Set DHAN_CLIENT_ID and DHAN_ACCESS_TOKEN in .env first.")

    def fetch_candles(self, symbol: str, timeframe: str, lookback_days: int = 5) -> List[Candle]:
        raise NotImplementedError(
            "DhanHQFeed is a verified-parameter stub: install `dhanhq`, resolve `security_id` "
            "from Dhan scrip master, and verify `intraday_minute_data()` signature in latest DhanHQ docs."
        )


def create_feed(feed_name: str = config.DATA_FEED) -> BaseMarketFeed:
    name = feed_name.upper()
    if name == "YAHOO_PARITY":
        return YahooParityFeed()
    if name == "KITE":
        return KiteConnectFeed()
    if name == "FYERS":
        return FyersV3Feed()
    if name == "DHAN":
        return DhanHQFeed()
    raise ValueError(f"Unknown DATA_FEED: {feed_name}")
