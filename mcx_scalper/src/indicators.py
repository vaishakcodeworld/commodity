"""
Causal, Look-Ahead-Free Technical Indicators for MCX Scalping
- Session VWAP (resets on MCX session start in Asia/Kolkata)
- EMA (9, 21, 200)
- Wilder RSI (14)
- Wilder ATR (14)
- Volume SMA (20)
- Completed-bar 15m HTF EMA alignment (zero look-ahead bias)
"""

from __future__ import annotations

from datetime import timedelta
from typing import List, Optional, Tuple

from src.models import Candle
from src.session import get_session_bounds, to_ist


def sma(values: List[float], period: int) -> List[Optional[float]]:
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n < period:
        return out
    window_sum = sum(values[:period])
    out[period - 1] = window_sum / period
    for i in range(period, n):
        window_sum += values[i] - values[i - period]
        out[i] = window_sum / period
    return out


def ema(values: List[float], period: int) -> List[Optional[float]]:
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n < period:
        return out
    k = 2.0 / (period + 1.0)
    seed = sum(values[:period]) / period
    out[period - 1] = seed
    prev = seed
    for i in range(period, n):
        prev = values[i] * k + prev * (1.0 - k)
        out[i] = prev
    return out


def rsi(closes: List[float], period: int = 14) -> List[Optional[float]]:
    n = len(closes)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n <= period:
        return out

    gains = 0.0
    losses = 0.0
    for i in range(1, period + 1):
        diff = closes[i] - closes[i - 1]
        if diff >= 0:
            gains += diff
        else:
            losses += -diff

    avg_gain = gains / period
    avg_loss = losses / period
    out[period] = 100.0 if avg_loss == 0 else 100.0 - (100.0 / (1.0 + avg_gain / avg_loss))

    for i in range(period + 1, n):
        diff = closes[i] - closes[i - 1]
        gain = diff if diff > 0 else 0.0
        loss = -diff if diff < 0 else 0.0
        avg_gain = (avg_gain * (period - 1) + gain) / period
        avg_loss = (avg_loss * (period - 1) + loss) / period
        if avg_loss == 0:
            out[i] = 100.0
        else:
            rs = avg_gain / avg_loss
            out[i] = 100.0 - (100.0 / (1.0 + rs))
    return out


def atr(candles: List[Candle], period: int = 14) -> List[Optional[float]]:
    n = len(candles)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n <= period:
        return out

    trs: List[float] = [0.0] * n
    for i in range(1, n):
        c = candles[i]
        prev_c = candles[i - 1]
        trs[i] = max(
            c.high - c.low,
            abs(c.high - prev_c.close),
            abs(c.low - prev_c.close),
        )

    seed = sum(trs[1 : period + 1]) / period
    out[period] = seed
    prev = seed
    for i in range(period + 1, n):
        prev = (prev * (period - 1) + trs[i]) / period
        out[i] = prev
    return out


def session_vwap(candles: List[Candle]) -> List[Optional[float]]:
    """
    Computes Session VWAP resetting at each MCX session start date (IST).
    Ignores bars prior to session start on evening-only holidays.
    """
    out: List[Optional[float]] = [None] * len(candles)
    cur_session_date = None
    cum_pv = 0.0
    cum_vol = 0.0

    for i, c in enumerate(candles):
        dt_ist = to_ist(c.timestamp)
        d = dt_ist.date()
        bounds = get_session_bounds(d)
        if bounds is not None and dt_ist < bounds[0]:
            # Pre-session bar (e.g. before 17:00 on evening-only session): keep previous or None
            continue

        if cur_session_date != d:
            cur_session_date = d
            cum_pv = 0.0
            cum_vol = 0.0

        typical = (c.high + c.low + c.close) / 3.0
        vol = max(c.volume, 0.0)
        cum_pv += typical * vol
        cum_vol += vol
        out[i] = (cum_pv / cum_vol) if cum_vol > 0 else typical

    return out


def align_htf_bias(
    exec_candles: List[Candle],
    htf_candles: List[Candle],
    exec_tf_minutes: int,
    htf_tf_minutes: int = 15,
    htf_ema_period: int = 21,
) -> List[str]:
    """
    Maps strictly CLOSED higher-timeframe (15m) EMA bias onto execution bars.
    Zero look-ahead guarantee: a 15m bar is only visible once its close time
    (htf.timestamp + htf_tf_minutes) <= (exec.timestamp + exec_tf_minutes).
    """
    n = len(exec_candles)
    biases: List[str] = ["NEUTRAL"] * n
    if not htf_candles:
        return biases

    htf_closes = [c.close for c in htf_candles]
    htf_ema = ema(htf_closes, htf_ema_period)
    htf_delta = timedelta(minutes=htf_tf_minutes)
    exec_delta = timedelta(minutes=exec_tf_minutes)

    j = -1
    m = len(htf_candles)
    for i, ec in enumerate(exec_candles):
        exec_close_t = to_ist(ec.timestamp) + exec_delta
        while j + 1 < m and (to_ist(htf_candles[j + 1].timestamp) + htf_delta) <= exec_close_t:
            j += 1

        if j >= 0 and htf_ema[j] is not None:
            if htf_candles[j].close > htf_ema[j]:
                biases[i] = "BULLISH"
            elif htf_candles[j].close < htf_ema[j]:
                biases[i] = "BEARISH"
    return biases


def resample_candles(candles: List[Candle], target_minutes: int) -> List[Candle]:
    """Aggregates lower-timeframe candles into aligned IST higher-timeframe candles."""
    if not candles:
        return []
    buckets: List[Candle] = []
    cur_bucket_start = None
    o = h = l = c = v = 0.0

    for bar in candles:
        dt = to_ist(bar.timestamp)
        total_mins = dt.hour * 60 + dt.minute
        bucket_mins = (total_mins // target_minutes) * target_minutes
        bucket_start = dt.replace(hour=bucket_mins // 60, minute=bucket_mins % 60, second=0, microsecond=0)
        if cur_bucket_start != bucket_start:
            if cur_bucket_start is not None:
                buckets.append(Candle(cur_bucket_start, o, h, l, c, v))
            cur_bucket_start = bucket_start
            o, h, l, c, v = bar.open, bar.high, bar.low, bar.close, bar.volume
        else:
            h = max(h, bar.high)
            l = min(l, bar.low)
            c = bar.close
            v += bar.volume

    if cur_bucket_start is not None:
        buckets.append(Candle(cur_bucket_start, o, h, l, c, v))
    return buckets
