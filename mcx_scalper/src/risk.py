"""
Risk Management, Position Sizing & MCX Futures Cost/Slippage Model
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Dict, Optional, Tuple

import config
from src.session import to_ist


@dataclass(frozen=True)
class TradeCostResult:
    gross_pnl_inr: float
    slippage_inr: float
    charges_inr: float
    net_pnl_inr: float
    breakdown: Dict[str, float]


def calculate_mcx_costs(
    side: str,
    entry_price: float,
    exit_price: float,
    lots: int,
    lot_multiplier: float,
    tick_size: float = 1.0,
    cost_cfg: config.CostConfig = config.COST_CONFIG,
) -> TradeCostResult:
    """
    Computes gross P&L, 2-sided slippage, and full Indian MCX non-agri futures statutory charges:
      - CTT: 0.01% on sell side
      - MCX Exchange Transaction Charge: 0.0021% both sides (configurable)
      - Stamp Duty: 0.002% on buy side
      - SEBI Turnover Fee: INR 10 per crore (0.0001%) both sides
      - Brokerage: min(INR 20, 0.03%) per executed order
      - GST: 18% on (Brokerage + Exchange Txn Charge + SEBI Fee)
    """
    qty_units = lots * lot_multiplier
    if side == "BUY":
        gross = (exit_price - entry_price) * qty_units
        buy_turnover = entry_price * qty_units
        sell_turnover = exit_price * qty_units
    else:
        gross = (entry_price - exit_price) * qty_units
        buy_turnover = exit_price * qty_units
        sell_turnover = entry_price * qty_units

    total_turnover = buy_turnover + sell_turnover

    slippage_inr = 2.0 * cost_cfg.slippage_ticks_per_side * tick_size * qty_units
    brokerage_buy = min(cost_cfg.brokerage_flat_per_order, buy_turnover * cost_cfg.brokerage_pct_cap)
    brokerage_sell = min(cost_cfg.brokerage_flat_per_order, sell_turnover * cost_cfg.brokerage_pct_cap)
    brokerage = brokerage_buy + brokerage_sell

    ctt = sell_turnover * cost_cfg.ctt_sell_rate
    exchange_txn = total_turnover * cost_cfg.mcx_exchange_txn_rate
    stamp_duty = buy_turnover * cost_cfg.stamp_duty_buy_rate
    sebi_fee = total_turnover * cost_cfg.sebi_turnover_rate
    gst = cost_cfg.gst_rate * (brokerage + exchange_txn + sebi_fee)

    charges_inr = brokerage + ctt + exchange_txn + stamp_duty + sebi_fee + gst
    net_pnl = gross - slippage_inr - charges_inr

    return TradeCostResult(
        gross_pnl_inr=round(gross, 2),
        slippage_inr=round(slippage_inr, 2),
        charges_inr=round(charges_inr, 2),
        net_pnl_inr=round(net_pnl, 2),
        breakdown={
            "brokerage": round(brokerage, 2),
            "ctt": round(ctt, 2),
            "exchange_txn": round(exchange_txn, 2),
            "stamp_duty": round(stamp_duty, 2),
            "sebi_fee": round(sebi_fee, 2),
            "gst": round(gst, 2),
        },
    )


class RiskManager:
    """
    Enforces daily risk limits:
      - Max risk per trade (default 1% of capital)
      - Max trades per day (default 5)
      - Max daily loss kill-switch (default 2% of capital)
      - Cooldown after N consecutive losses (default 30 min after 2 losses)
    """

    def __init__(self, risk_cfg: config.RiskConfig = config.RISK_CONFIG) -> None:
        self.cfg = risk_cfg
        self.capital = risk_cfg.capital_inr
        self.current_day: Optional[date] = None
        self.daily_trades: int = 0
        self.daily_net_pnl: float = 0.0
        self.consecutive_losses: int = 0
        self.cooldown_until: Optional[datetime] = None

    def _roll_day_if_needed(self, dt_ist: datetime) -> None:
        d = to_ist(dt_ist).date()
        if self.current_day != d:
            self.current_day = d
            self.daily_trades = 0
            self.daily_net_pnl = 0.0
            self.consecutive_losses = 0
            self.cooldown_until = None

    def can_take_trade(self, now_ist: datetime) -> Tuple[bool, str]:
        dt = to_ist(now_ist)
        self._roll_day_if_needed(dt)

        if self.daily_trades >= self.cfg.max_trades_per_day:
            return False, f"Max daily trades reached ({self.cfg.max_trades_per_day})"

        daily_loss_limit = -(self.capital * self.cfg.max_daily_loss_pct)
        if self.daily_net_pnl <= daily_loss_limit:
            return False, (
                f"Daily loss kill-switch triggered (Net P&L Rs {self.daily_net_pnl:.2f} "
                f"<= Rs {daily_loss_limit:.2f})"
            )

        if self.cooldown_until is not None and dt < self.cooldown_until:
            rem_mins = int((self.cooldown_until - dt).total_seconds() // 60) + 1
            return False, f"Consecutive-loss cooldown active ({rem_mins} min remaining)"

        return True, "OK"

    def compute_lot_quantity(
        self,
        entry_price: float,
        stop_loss: float,
        lot_multiplier: float,
    ) -> Tuple[int, float, Optional[str]]:
        risk_budget = self.capital * self.cfg.max_risk_per_trade_pct
        risk_per_lot = abs(entry_price - stop_loss) * lot_multiplier
        if risk_per_lot <= 0:
            return 0, 0.0, "Invalid stop-loss distance (0)"

        lots = int(risk_budget // risk_per_lot)
        if lots < 1:
            if self.cfg.allow_min_one_lot_if_over_risk:
                return 1, round(risk_per_lot, 2), (
                    f"1 lot risk (Rs {risk_per_lot:.0f}) exceeds 1% risk budget (Rs {risk_budget:.0f})"
                )
            return 0, round(risk_per_lot, 2), (
                f"Skipped: 1 lot risk (Rs {risk_per_lot:.0f}) exceeds max risk budget (Rs {risk_budget:.0f})"
            )

        return lots, round(lots * risk_per_lot, 2), None

    def record_closed_trade(self, net_pnl_inr: float, exit_time_ist: datetime) -> None:
        dt = to_ist(exit_time_ist)
        self._roll_day_if_needed(dt)
        self.daily_trades += 1
        self.daily_net_pnl += net_pnl_inr
        self.capital += net_pnl_inr

        if net_pnl_inr < 0:
            self.consecutive_losses += 1
            if self.consecutive_losses >= self.cfg.consecutive_loss_limit:
                self.cooldown_until = dt + timedelta(minutes=self.cfg.loss_cooldown_minutes)
        else:
            self.consecutive_losses = 0
            self.cooldown_until = None
