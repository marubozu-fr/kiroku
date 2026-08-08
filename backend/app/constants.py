"""Application-wide constants shared across services (issue #263).

Timeframe units are stored lowercase everywhere — trades, screenshots,
per-trade chart overrides and preferences. Case never carries meaning: no two
units may differ only by case, so a future "months" unit will be 'mo', never
'M'. Every write path normalises through `normalize_timeframe_unit` before the
value reaches the database, so readers can rely on the invariant instead of
sprinkling defensive `.lower()` calls.
"""
from typing import Any

from app.errors import ValidationError

# Ascending sort weight per timeframe unit: minutes < hours < days < weeks.
TIMEFRAME_UNIT_WEIGHTS: dict[str, int] = {"m": 1, "h": 2, "d": 3, "w": 4}

# The single definition of the accepted timeframe units; derived from the sort
# weights so the two can never drift apart.
TIMEFRAME_UNITS: frozenset[str] = frozenset(TIMEFRAME_UNIT_WEIGHTS)

# Unit list for error messages, in ascending order ("m, h, d, w").
TIMEFRAME_UNITS_LABEL: str = ", ".join(TIMEFRAME_UNIT_WEIGHTS)


def normalize_timeframe_unit(unit: Any) -> str:
  """Lowercase a timeframe unit and validate it against TIMEFRAME_UNITS.

  Normalising before validating keeps older clients working ('D' is accepted
  and stored as 'd') while guaranteeing only lowercase units are persisted.
  Raises ValidationError (HTTP 400) for anything else.
  """
  normalized = unit.lower() if isinstance(unit, str) else unit
  if normalized not in TIMEFRAME_UNITS:
    raise ValidationError(
      f"Invalid timeframe unit '{unit}'. Valid units: {TIMEFRAME_UNITS_LABEL}"
    )
  return normalized
