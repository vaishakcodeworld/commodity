"""
Closed-Candle MCX Scalping Strategy Engine
==========================================
Evaluates signals strictly on closed bars (anti-repaint mandatory rule).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import List, Optional

import config
from src.indicators import align_htf_bias, atr, ema, rsi, session_vwap, sma
from src.models import Candle
from src.session import to_ist


def timeframe_to_minutes(tf: str) -> int:
    tf = tf.strip().lower()
    if tf.endswith("m"):
        return int(tf[:-1])
    if tf.endswith("h"):
        return int(tf[:-1]) * 60
    raise ValueError(f"Unsupported timeframe: {tf}")


def filter_closed_candles(
    candles: List[Candle],
    tf_minutes: int,
    now_ist: Optional[datetime] = None,
) -> List[Candle]:
    """
    Mandatory Anti-Repaint Rule:
    Excludes any candle whose closing timestamp is still in the future relative to `now_ist`.
    """
    if not candles:
        return []
    now = to_ist(now_ist or datetime.now())
    delta = timedelta(minutes=tf_minutes)
    return [c for c in candles if (to_ist(c.timestamp) + delta) <= now]


@dataclass(frozen=True)
class IndicatorTable:
    vwap: List[Optional[float]]
    ema9: List[Optional[float]]
    ema21: List[Optional[float]]
    ema200: List[Optional[float]]
    rsi14: List[Optional[float]]
    atr14: List[Optional[float]]
    vol_sma20: List[Optional[float]]
    htf_bias: List[str]


def compute_indicator_table(
    exec_candles: List[Candle],
    htf_candles: List[Candle],
    exec_tf_minutes: int,
    htf_tf_minutes: int = 15,
) -> IndicatorTable:
    closes = [c.close for c in exec_candles]
    vols = [c.volume for c in exec_candles]
    return IndicatorTable(
        vwap=session_vwap(exec_candles),
        ema9=ema(closes, config.EMA_FAST),
        ema21=ema(closes, config.EMA_MID),
        ema200=ema(closes, config.EMA_TREND),
        rsi14=rsi(closes, config.RSI_PERIOD),
        atr14=atr(exec_candles, config.ATR_PERIOD),
        vol_sma20=sma(vols, config.VOL_SMA_PERIOD),
        htf_bias=align_htf_bias(
            exec_candles,
            htf_candles,
            exec_tf_minutes=exec_tf_minutes,
            htf_tf_minutes=htf_tf_minutes,
            htf_ema_period=config.HTF_EMA_PERIOD,
        ),
    )


@dataclass(frozen=True)
class RawSignalDecision:
    side: str                  # "BUY" | "SELL"
    trigger_type: str          # "EMA_CROSS" | "EMA_PULLBACK"
    entry_price: float
    stop_loss: float
    take_profit: float
    atr: float
    rsi: float
    vwap: float
    ema9: float
    ema21: float
    ema200: float
    htf_bias: str
    risk_reward: float


def evaluate_bar_signal(
    candles: List[Candle],
    table: IndicatorTable,
    idx: int,
    tick_size: float = 1.0,
) -> Optional[RawSignalDecision]:
    """
    Evaluates BUY or SELL entry conditions strictly at closed bar index `idx`.
    Requires `idx >= 1` for crossover & RSI slope checks.
    """
    if idx < 1 or idx >= len(candles):
        return None

    c = candles[idx]
    prev_c = candles[idx - 1]

    vwap_v = table.vwap[idx]
    e9 = table.ema9[idx]
    e21 = table.ema21[idx]
    e200 = table.ema200[idx]
    r = table.rsi14[idx]
    a = table.atr14[idx]
    vsma = table.vol_sma20[idx]
    bias = table.htf_bias[idx]

    prev_e9 = table.ema9[idx - 1]
    prev_e21 = table.ema21[idx - 1]
    prev_r = table.rsi14[idx - 1]

    if None in (vwap_v, e9, e21, e200, r, a, vsma, prev_e9, prev_e21, prev_r):
        return None
    if a <= 0 or c.volume <= vsma:
        return None

    def _round_tick(price: float) -> float:
        if tick_size <= 0:
            return round(price, 2)
        return round(round(price / tick_size) * tick_size, 4)

    # --- LONG CHECK ---
    long_trend_ok = c.close > vwap_v and c.close > e200 and bias == "BULLISH"
    long_rsi_ok = 50.0 < r <= config.RSI_OVERBOUGHT and r > prev_r
    long_cross = prev_e9 <= prev_e21 and e9 > e21
    long_pullback = (
        config.ALLOW_PULLBACK_ENTRY
        and e9 > e21
        and (prev_c.low <= prev_e9 or c.low <= e21)
        and c.close > e9
        and c.close > c.open
    )

    if long_trend_ok and long_rsi_ok and (long_cross or long_pullback):
        entry = _round_tick(c.close)
        sl = _round_tick(entry - config.SL_ATR_MULT * a)
        tp = _round_tick(entry + config.TP_ATR_MULT * a)
        risk = max(entry - sl, tick_size)
        reward = max(tp - entry, 0.0)
        return RawSignalDecision(
            side="BUY",
            trigger_type="EMA_CROSS" if long_cross else "EMA_PULLBACK",
            entry_price=entry,
            stop_loss=sl,
            take_profit=tp,
            atr=round(a, 4),
            rsi=round(r, 2),
            vwap=round(vwap_v, 2),
            ema9=round(e9, 2),
            ema21=round(e21, 2),
            ema200=round(e200, 2),
            htf_bias=bias,
            risk_reward=round(reward / risk, 2),
        )

    # --- SHORT CHECK ---
    short_trend_ok = c.close < vwap_v and c.close < e200 and bias == "BEARISH"
    short_rsi_ok = config.RSI_OVERSOLD <= r < 50.0 and r < prev_r
    short_cross = prev_e9 >= prev_e21 and e9 < e21
    short_pullback = (
        config.ALLOW_PULLBACK_ENTRY
        and e9 < e21
        and (prev_c.high >= prev_e9 or c.high >= e21)
        and c.close < e9
        and c.close < c.open
    )

    if short_trend_ok and short_rsi_ok and (short_cross or short_pullback):
        entry = _round_tick(c.close)
        sl = _round_tick(entry + config.SL_ATR_MULT * a)
        tp = _round_tick(entry - config.TP_ATR_MULT * a)
        risk = max(sl - entry, tick_size)
        reward = max(entry - tp, 0.0)
        return RawSignalDecision(
            side="SELL",
            trigger_type="EMA_CROSS" if short_cross else "EMA_PULLBACK",
            entry_price=entry,
            stop_loss=sl,
            take_profit=tp,
            atr=round(a, 4),
            rsi=round(r, 2),
            vwap=round(vwap_v, 2),
            ema9=round(e9, 2),
            ema21=round(e21, 2),
            ema200=round(e200, 2),
            htf_bias=bias,
            risk_reward=round(reward / risk, 2),
        )

    return None
