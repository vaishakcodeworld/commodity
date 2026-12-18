"""Core domain models for MCX scalping bot and backtester."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Dict, List, Optional


@dataclass(frozen=True)
class Candle:
    timestamp: datetime  # Bar OPEN time in Asia/Kolkata IST
    open: float
    high: float
    low: float
    close: float
    volume: float


@dataclass(frozen=True)
class Signal:
    symbol: str
    contract_name: str
    side: str                   # "BUY" | "SELL"
    bar_time: datetime          # Closed execution bar timestamp (IST)
    timeframe: str
    entry_price: float
    stop_loss: float
    take_profit: float
    atr: float
    rsi: float
    vwap: float
    ema9: float
    ema21: float
    ema200: float
    htf_bias: str               # "BULLISH" | "BEARISH"
    trigger_type: str           # "EMA_CROSS" | "EMA_PULLBACK"
    lots: int
    lot_multiplier: float
    risk_reward: float
    risk_inr: float
    rollover_warning: Optional[str] = None
    macro_tag: Optional[str] = None


@dataclass
class PaperPosition:
    symbol: str
    contract_name: str
    side: str
    entry_time: datetime
    entry_price: float
    stop_loss: float
    initial_stop_loss: float
    take_profit: float
    lots: int
    lot_multiplier: float
    risk_per_unit: float
    trailing_activated: bool = False
    bars_held: int = 0


@dataclass
class TradeRecord:
    symbol: str
    side: str
    entry_time: datetime
    exit_time: datetime
    entry_price: float
    exit_price: float
    lots: int
    lot_multiplier: float
    exit_reason: str            # "TP" | "SL" | "TRAILING_SL" | "HARD_EXIT_2315" | "EOD"
    gross_pnl_inr: float
    slippage_inr: float
    charges_inr: float
    charges_breakdown: Dict[str, float] = field(default_factory=dict)
    net_pnl_inr: float = 0.0
