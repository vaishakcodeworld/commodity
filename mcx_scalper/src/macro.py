"""
Optional Macro Context & US Index Correlation Tagging (Non-Blocking by Default)
===============================================================================
Fetches:
  - USD/INR daily % change (INR=X)
  - US Dollar Index DXY % change & Gold/Silver inverse bias (DX-Y.NYB)
  - US Indices: S&P 500 (^GSPC), Nasdaq (^IXIC), Dow Jones (^DJI), US 10Y Yield (^TNX)
  - Trailing 30-day Pearson return correlation (r) with COMEX/NYMEX commodity proxy
"""

from __future__ import annotations

import logging
import math
import time
from typing import Dict, List, Optional

import config
from src.feeds import _fetch_yahoo_raw
from src.models import Candle

logger = logging.getLogger("mcx_scalper.macro")


def pearson_return_corr(candles_a: List[Candle], candles_b: List[Candle], max_days: int = 30) -> Optional[float]:
    if len(candles_a) < 15 or len(candles_b) < 15:
        return None
    ret_a = {
        candles_a[i].timestamp.date(): (candles_a[i].close - candles_a[i - 1].close) / candles_a[i - 1].close
        for i in range(1, len(candles_a))
        if candles_a[i - 1].close > 0
    }
    pairs = []
    for i in range(1, len(candles_b)):
        prev_c = candles_b[i - 1].close
        if prev_c <= 0:
            continue
        d = candles_b[i].timestamp.date()
        if d in ret_a:
            pairs.append((ret_a[d], (candles_b[i].close - prev_c) / prev_c))

    pairs = pairs[-max_days:]
    if len(pairs) < 12:
        return None
    mx = sum(x for x, _ in pairs) / len(pairs)
    my = sum(y for _, y in pairs) / len(pairs)
    num = sum((x - mx) * (y - my) for x, y in pairs)
    dx = sum((x - mx) ** 2 for x, _ in pairs)
    dy = sum((y - my) ** 2 for _, y in pairs)
    den = math.sqrt(dx * dy)
    return round(num / den, 2) if den > 0 else 0.0


class MacroContextProvider:
    def __init__(self, ttl_seconds: int = 120) -> None:
        self.ttl_seconds = ttl_seconds
        self._last_ts: float = 0.0
        self._cached: Dict[str, dict] = {}

    def _fetch_series(self, symbol: str) -> Optional[dict]:
        candles, live = _fetch_yahoo_raw(symbol, range_str="3mo", interval="1d", timeout=5)
        if len(candles) < 2:
            return None
        prev_close = candles[-2].close
        curr = live or candles[-1].close
        if prev_close <= 0:
            return None
        pct = round(((curr - prev_close) / prev_close) * 100.0, 2)
        return {"pct": pct, "candles": candles}

    def refresh(self) -> Dict[str, dict]:
        now = time.time()
        if self._cached and (now - self._last_ts) < self.ttl_seconds:
            return self._cached

        snapshot: Dict[str, dict] = {}
        try:
            for sym in ("INR=X", "DX-Y.NYB", "^GSPC", "^IXIC", "^DJI", "^TNX", "GC=F", "SI=F", "CL=F"):
                res = self._fetch_series(sym)
                if res:
                    snapshot[sym] = res
            self._cached = snapshot
            self._last_ts = now
        except Exception as exc:
            logger.debug("Macro context fetch skipped: %s", exc)
        return self._cached

    def format_tag(self, symbol: str, signal_side: str) -> Optional[str]:
        if not config.ENABLE_MACRO_CONTEXT:
            return None
        snap = self.refresh()
        if not snap:
            return None

        spec = config.INSTRUMENTS.get(symbol, {})
        proxy = spec.get("yahoo_proxy")
        proxy_entry = snap.get(proxy) if proxy else None
        parts = []

        if "INR=X" in snap:
            parts.append(f"USD/INR {snap['INR=X']['pct']:+.2f}%")

        if "DX-Y.NYB" in snap:
            dxy_pct = snap["DX-Y.NYB"]["pct"]
            r_dxy = pearson_return_corr(proxy_entry["candles"], snap["DX-Y.NYB"]["candles"]) if proxy_entry else None
            r_str = f", r={r_dxy}" if r_dxy is not None else ""
            parts.append(f"DXY {dxy_pct:+.2f}%{r_str}")

        if "^GSPC" in snap:
            sp_pct = snap["^GSPC"]["pct"]
            r_sp = pearson_return_corr(proxy_entry["candles"], snap["^GSPC"]["candles"]) if proxy_entry else None
            r_str = f", r={r_sp}" if r_sp is not None else ""
            parts.append(f"S&P500 {sp_pct:+.2f}%{r_str}")

        if "^TNX" in snap and spec.get("commodity_group") in {"GOLD", "SILVER"}:
            parts.append(f"US10Y {snap['^TNX']['pct']:+.2f}%")

        if proxy_entry:
            p_chg = proxy_entry["pct"]
            aligned = (signal_side == "BUY" and p_chg > 0) or (signal_side == "SELL" and p_chg < 0)
            parts.append(f"{proxy} {p_chg:+.2f}% ({'Aligned' if aligned else 'Divergent'})")

        return " | ".join(parts) if parts else None
