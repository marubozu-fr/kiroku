import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services.analytics_service import _sort_timeframe_tokens

# ---------------------------------------------------------------------------
# Shared helpers (self-contained — no cross-file imports)
# ---------------------------------------------------------------------------


def _create_asset(
  client: TestClient,
  name: str = "EURUSD",
  category: str = "Forex",
  currency: str = "USD",
) -> int:
  resp = client.post(
    "/api/assets", json={"name": name, "category": category, "currency": currency}
  )
  assert resp.status_code == 201, resp.text
  return resp.json()["data"]["id"]


def _create_tag(client: TestClient, name: str) -> int:
  resp = client.post("/api/tags", json={"name": name})
  assert resp.status_code == 201, resp.text
  return resp.json()["data"]["id"]


def _create_emotion(client: TestClient, name: str) -> int:
  resp = client.post(
    "/api/emotions",
    json={"name": name, "severity": "Good", "category": "Emotional State"},
  )
  assert resp.status_code == 201, resp.text
  return resp.json()["data"]["id"]


def _trade(
  client: TestClient,
  asset_id: int,
  date: str,
  exit_price: float,
  **overrides: object,
) -> int:
  """Create a Long trade: Buy 100 / stop 90 / Sell exit_price → perf_r = (price-100)/10.

  `date` is used for both activities by default; pass `exit_date` to span time.
  """
  exit_date = overrides.pop("exit_date", date)
  payload: dict = {
    "asset_id": asset_id,
    "stop_loss": 90.0,
    "activities": [
      {"type": "Buy", "price": 100.0, "quantity": 1.0, "date": date},
      {"type": "Sell", "price": exit_price, "quantity": 1.0, "date": exit_date},
    ],
  }
  payload.update(overrides)
  resp = client.post("/api/trades", json=payload)
  assert resp.status_code == 201, resp.text
  return resp.json()["data"]["id"]


def _open_trade(client: TestClient, asset_id: int, date: str, **overrides: object) -> int:
  """Create an Open trade (single Buy, no exit) → null performance_r."""
  payload: dict = {
    "asset_id": asset_id,
    "activities": [{"type": "Buy", "price": 100.0, "quantity": 1.0, "date": date}],
  }
  payload.update(overrides)
  resp = client.post("/api/trades", json=payload)
  assert resp.status_code == 201, resp.text
  return resp.json()["data"]["id"]


def _stats(client: TestClient, query: str = "") -> dict:
  resp = client.get(f"/api/analytics/statistics{query}")
  assert resp.status_code == 200, resp.text
  body = resp.json()
  assert body["error"] is None
  return body["data"]


# ---------------------------------------------------------------------------
# 1. Empty dataset
# ---------------------------------------------------------------------------


def test_statistics_no_trades() -> None:
  """No trades → zeroed stats, null profit_factor/best/worst, empty filters."""
  with TestClient(app) as client:
    data = _stats(client)

  s = data["statistics"]
  assert s["total_trades"] == 0
  assert s["winning_trades"] == 0
  assert s["losing_trades"] == 0
  assert s["breakeven_trades"] == 0
  assert s["total_pnl"] == pytest.approx(0.0)
  assert s["avg_pnl"] == pytest.approx(0.0)
  assert s["win_rate"] == pytest.approx(0.0)
  assert s["avg_win"] == pytest.approx(0.0)
  assert s["avg_loss"] == pytest.approx(0.0)
  assert s["expectancy"] == pytest.approx(0.0)
  assert s["profit_factor"] is None
  assert s["avg_duration_hours"] == pytest.approx(0.0)
  assert s["winning_streak"] == 0
  assert s["losing_streak"] == 0
  assert s["best_trade"] is None
  assert s["worst_trade"] is None

  f = data["available_filters"]
  assert f["assets"] == []
  assert f["directions"] == []
  assert f["timeframes"] == []
  assert f["tags"] == []
  assert f["emotions"] == []
  assert f["types"] == []
  assert f["date_range"] == {"min": None, "max": None}


# ---------------------------------------------------------------------------
# 2. Single trade
# ---------------------------------------------------------------------------


def test_statistics_single_winning_trade() -> None:
  """One +2R winner → derived stats, profit_factor null (no losses)."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)  # +2R
    data = _stats(client)

  s = data["statistics"]
  assert s["total_trades"] == 1
  assert s["winning_trades"] == 1
  assert s["losing_trades"] == 0
  assert s["total_pnl"] == pytest.approx(2.0)
  assert s["avg_pnl"] == pytest.approx(2.0)
  assert s["win_rate"] == pytest.approx(100.0)
  assert s["avg_win"] == pytest.approx(2.0)
  assert s["avg_loss"] == pytest.approx(0.0)
  assert s["expectancy"] == pytest.approx(2.0)
  assert s["profit_factor"] is None  # no losses
  assert s["winning_streak"] == 1
  assert s["losing_streak"] == 0
  assert s["best_trade"] == pytest.approx(2.0)
  assert s["worst_trade"] == pytest.approx(2.0)


# ---------------------------------------------------------------------------
# 3. Mixed results — full KPI verification + open trade + streaks
# ---------------------------------------------------------------------------


def test_statistics_mixed_results() -> None:
  """
  Five trades by date:
    2024-01: +2R win
    2024-02: +1R win
    2024-03: -1R loss
    2024-04: +3R win
    2024-05: open (null perf_r) — counts in total only

  perfs = [+2, +1, -1, +3], n = 4
    total_trades = 5
    winning = 3, losing = 1, breakeven = 0
    total_pnl = 5.0, avg_pnl = round(5/4, 2) = 1.25
    win_rate = round(3/4*100, 2) = 75.0
    avg_win = (2+1+3)/3 = 2.0, avg_loss = 1.0
    expectancy = round(3/4*2.0 - 1/4*1.0, 2) = round(1.5 - 0.25, 2) = 1.25
    profit_factor = round(6/1, 2) = 6.0
    best = 3.0, worst = -1.0
    winning_streak = 2 (Jan, Feb), losing_streak = 1
  """
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)  # +2R
    _trade(client, asset_id, "2024-02-10", 110.0)  # +1R
    _trade(client, asset_id, "2024-03-10", 90.0)   # -1R
    _trade(client, asset_id, "2024-04-10", 130.0)  # +3R
    _open_trade(client, asset_id, "2024-05-10")    # open
    data = _stats(client)

  s = data["statistics"]
  assert s["total_trades"] == 5
  assert s["winning_trades"] == 3
  assert s["losing_trades"] == 1
  assert s["breakeven_trades"] == 0
  assert s["total_pnl"] == pytest.approx(5.0)
  assert s["avg_pnl"] == pytest.approx(1.25)
  assert s["win_rate"] == pytest.approx(75.0)
  assert s["avg_win"] == pytest.approx(2.0)
  assert s["avg_loss"] == pytest.approx(1.0)
  assert s["expectancy"] == pytest.approx(1.25)
  assert s["profit_factor"] == pytest.approx(6.0)
  assert s["best_trade"] == pytest.approx(3.0)
  assert s["worst_trade"] == pytest.approx(-1.0)
  assert s["winning_streak"] == 2
  assert s["losing_streak"] == 1


# ---------------------------------------------------------------------------
# 4. profit_factor null when there are no losses but multiple winners
# ---------------------------------------------------------------------------


def test_statistics_profit_factor_null_without_losses() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)  # +2R
    _trade(client, asset_id, "2024-02-10", 115.0)  # +1.5R
    data = _stats(client)

  assert data["statistics"]["profit_factor"] is None


# ---------------------------------------------------------------------------
# 5. Missed opportunity toggle
# ---------------------------------------------------------------------------


def test_statistics_excludes_missed_by_default() -> None:
  """A missed-opportunity trade is excluded unless include_missed=true."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)  # +2R counted
    _trade(client, asset_id, "2024-02-10", 130.0, missed_opportunity=True)  # +3R excluded

    default = _stats(client)
    included = _stats(client, "?include_missed=true")

  assert default["statistics"]["total_trades"] == 1
  assert default["statistics"]["total_pnl"] == pytest.approx(2.0)
  assert included["statistics"]["total_trades"] == 2
  assert included["statistics"]["total_pnl"] == pytest.approx(5.0)


# ---------------------------------------------------------------------------
# 6. Date range filter
# ---------------------------------------------------------------------------


def test_statistics_date_filters() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)  # +2R
    _trade(client, asset_id, "2024-06-10", 110.0)  # +1R
    _trade(client, asset_id, "2024-12-10", 90.0)   # -1R

    only_june = _stats(client, "?date_from=2024-03-01&date_to=2024-09-01")

  s = only_june["statistics"]
  assert s["total_trades"] == 1
  assert s["total_pnl"] == pytest.approx(1.0)


# ---------------------------------------------------------------------------
# 7. Asset / direction / type filters
# ---------------------------------------------------------------------------


def test_statistics_asset_and_type_filters() -> None:
  with TestClient(app) as client:
    a1 = _create_asset(client, name="EURUSD")
    a2 = _create_asset(client, name="GBPUSD")
    _trade(client, a1, "2024-01-10", 120.0, account_type="live")   # +2R
    _trade(client, a2, "2024-02-10", 110.0, account_type="demo")   # +1R

    by_asset = _stats(client, f"?asset_ids={a1}")
    by_type = _stats(client, "?types=Demo")

  assert by_asset["statistics"]["total_trades"] == 1
  assert by_asset["statistics"]["total_pnl"] == pytest.approx(2.0)
  assert by_type["statistics"]["total_trades"] == 1
  assert by_type["statistics"]["total_pnl"] == pytest.approx(1.0)


def test_statistics_direction_filter() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)  # Long (Buy first)
    # Short trade: Sell first then Buy back lower → profit.
    client.post(
      "/api/trades",
      json={
        "asset_id": asset_id,
        "stop_loss": 110.0,
        "activities": [
          {"type": "Sell", "price": 100.0, "quantity": 1.0, "date": "2024-02-10"},
          {"type": "Buy", "price": 90.0, "quantity": 1.0, "date": "2024-02-11"},
        ],
      },
    )

    longs = _stats(client, "?direction=Long")
    shorts = _stats(client, "?direction=Short")

  assert longs["statistics"]["total_trades"] == 1
  assert shorts["statistics"]["total_trades"] == 1


# ---------------------------------------------------------------------------
# 8. Tags AND / OR logic
# ---------------------------------------------------------------------------


def test_statistics_tags_and_or_logic() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    t1 = _create_tag(client, "Breakout")
    t2 = _create_tag(client, "Pullback")

    _trade(client, asset_id, "2024-01-10", 120.0, tag_ids=[t1])        # only t1
    _trade(client, asset_id, "2024-02-10", 110.0, tag_ids=[t1, t2])    # both
    _trade(client, asset_id, "2024-03-10", 130.0, tag_ids=[t2])        # only t2

    and_logic = _stats(client, f"?tag_ids={t1},{t2}&tags_logic=AND")
    or_logic = _stats(client, f"?tag_ids={t1},{t2}&tags_logic=OR")
    default_logic = _stats(client, f"?tag_ids={t1},{t2}")

  assert and_logic["statistics"]["total_trades"] == 1  # only the "both" trade
  assert or_logic["statistics"]["total_trades"] == 3   # any tag
  assert default_logic["statistics"]["total_trades"] == 1  # AND is the default


# ---------------------------------------------------------------------------
# 9. Emotion filter
# ---------------------------------------------------------------------------


def test_statistics_emotion_filter() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    e1 = _create_emotion(client, "Confident")
    e2 = _create_emotion(client, "Fearful")

    _trade(client, asset_id, "2024-01-10", 120.0, emotion_ids=[e1])
    _trade(client, asset_id, "2024-02-10", 110.0, emotion_ids=[e2])

    confident = _stats(client, f"?emotion_ids={e1}")

  assert confident["statistics"]["total_trades"] == 1
  assert confident["statistics"]["total_pnl"] == pytest.approx(2.0)


# ---------------------------------------------------------------------------
# 10. Timeframe filter + available filters reflect data
# ---------------------------------------------------------------------------


def test_statistics_timeframe_filter_and_available() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0, timeframe_unit="m", timeframe_value=15)
    _trade(client, asset_id, "2024-02-10", 110.0, timeframe_unit="h", timeframe_value=1)

    data = _stats(client)
    m15 = _stats(client, "?entry_timeframe=15m")

  assert set(data["available_filters"]["timeframes"]) == {"15m", "1h"}
  assert m15["statistics"]["total_trades"] == 1
  assert m15["statistics"]["total_pnl"] == pytest.approx(2.0)


def test_statistics_timeframe_filter_matches_normalised_units() -> None:
  """Units sent uppercase are stored lowercase, so one token covers both trades.

  Before issue #263 a 'D' unit was stored verbatim, so the available-filters
  list offered '1D' and '1d' as two separate options for the same timeframe.
  """
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0, timeframe_unit="D", timeframe_value=1)
    _trade(client, asset_id, "2024-02-10", 110.0, timeframe_unit="d", timeframe_value=1)

    data = _stats(client)
    daily = _stats(client, "?entry_timeframe=1d")

  assert data["available_filters"]["timeframes"] == ["1d"]
  assert daily["statistics"]["total_trades"] == 2


def test_statistics_available_timeframes_sorted_by_unit_weight() -> None:
  """available_filters.timeframes is sorted by unit weight then value (issue #269).

  Before this fix a plain alphabetical sort() produced '15m, 1d, 1h, 1m, 4h, 5m'.
  """
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    for unit, value in [("m", 1), ("m", 5), ("m", 15), ("h", 1), ("h", 4), ("d", 1)]:
      _trade(
        client,
        asset_id,
        "2024-01-10",
        110.0,
        timeframe_unit=unit,
        timeframe_value=value,
      )

    data = _stats(client)

  assert data["available_filters"]["timeframes"] == ["1m", "5m", "15m", "1h", "4h", "1d"]


def test_sort_timeframe_tokens_preserves_unparseable_tokens() -> None:
  """Tokens that don't match '{value}{unit}' are kept and sorted after valid ones.

  Mirrors the frontend sortTimeframeTokens helper (frontend/src/utils/timeframes.ts).
  """
  result = _sort_timeframe_tokens({"4h", "bogus", "1m", "also-bad", "1d"})

  assert result == ["1m", "4h", "1d", "also-bad", "bogus"]


# ---------------------------------------------------------------------------
# 11. P&L and duration range filters
# ---------------------------------------------------------------------------


def test_statistics_pnl_range_filter() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)  # +2R
    _trade(client, asset_id, "2024-02-10", 110.0)  # +1R
    _trade(client, asset_id, "2024-03-10", 90.0)   # -1R

    gte = _stats(client, "?pnl_operator=gte&pnl_value=1.5")
    lte = _stats(client, "?pnl_operator=lte&pnl_value=0")

  assert gte["statistics"]["total_trades"] == 1  # only +2R
  assert lte["statistics"]["total_trades"] == 1  # only -1R


def test_statistics_duration_range_filter() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    # Same-day trade → duration 0 minutes.
    _trade(client, asset_id, "2024-01-10", 120.0)
    # Two-day span → duration 2 days.
    _trade(
      client, asset_id, "2024-02-10", 110.0, exit_date="2024-02-12"
    )

    gte_day = _stats(client, "?duration_operator=gte&duration_value=1&duration_unit=days")

  assert gte_day["statistics"]["total_trades"] == 1
  assert gte_day["statistics"]["total_pnl"] == pytest.approx(1.0)


# ---------------------------------------------------------------------------
# 12. Combined filters
# ---------------------------------------------------------------------------


def test_statistics_combined_filters() -> None:
  with TestClient(app) as client:
    a1 = _create_asset(client, name="EURUSD")
    a2 = _create_asset(client, name="GBPUSD")
    tag = _create_tag(client, "Breakout")

    # Target trade: a1, live, tagged, in range.
    _trade(client, a1, "2024-05-10", 120.0, account_type="live", tag_ids=[tag])
    # Noise: wrong asset.
    _trade(client, a2, "2024-05-10", 130.0, account_type="live", tag_ids=[tag])
    # Noise: wrong type.
    _trade(client, a1, "2024-05-10", 130.0, account_type="demo", tag_ids=[tag])
    # Noise: out of date range.
    _trade(client, a1, "2024-01-10", 130.0, account_type="live", tag_ids=[tag])

    data = _stats(
      client,
      f"?asset_ids={a1}&types=Live&tag_ids={tag}"
      "&date_from=2024-03-01&date_to=2024-09-01",
    )

  assert data["statistics"]["total_trades"] == 1
  assert data["statistics"]["total_pnl"] == pytest.approx(2.0)


# ---------------------------------------------------------------------------
# 13. Available filters reflect actual data
# ---------------------------------------------------------------------------


def test_available_filters_reflect_data() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client, name="EURUSD", currency="USD")
    tag = _create_tag(client, "Breakout")
    emotion = _create_emotion(client, "Confident")
    _trade(
      client,
      asset_id,
      "2024-01-15",
      120.0,
      account_type="live",
      tag_ids=[tag],
      emotion_ids=[emotion],
      timeframe_unit="m",
      timeframe_value=15,
    )
    _trade(client, asset_id, "2026-06-10", 110.0, account_type="demo")

    f = _stats(client)["available_filters"]

  assert f["assets"] == [{"id": asset_id, "name": "EURUSD", "currency": "USD"}]
  assert f["directions"] == ["Long"]
  assert f["timeframes"] == ["15m"]
  assert f["tags"] == [{"id": tag, "name": "Breakout"}]
  assert f["emotions"] == [{"id": emotion, "name": "Confident"}]
  assert f["types"] == ["Live", "Demo"]
  assert f["date_range"] == {"min": "2024-01-15", "max": "2026-06-10"}


# ---------------------------------------------------------------------------
# 14. Empty filters return unfiltered results
# ---------------------------------------------------------------------------


def test_statistics_empty_filters_return_all() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)
    _trade(client, asset_id, "2024-02-10", 110.0)
    data = _stats(client)

  assert data["statistics"]["total_trades"] == 2


# ---------------------------------------------------------------------------
# 15. Trades endpoint — pagination and sorting
# ---------------------------------------------------------------------------


def _trades(client: TestClient, query: str = "") -> dict:
  resp = client.get(f"/api/analytics/trades{query}")
  assert resp.status_code == 200, resp.text
  body = resp.json()
  assert body["error"] is None
  return body["data"]


def test_trades_pagination() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    for i in range(1, 6):
      _trade(client, asset_id, f"2024-0{i}-10", 110.0)

    page1 = _trades(client, "?page=1&per_page=2")
    page3 = _trades(client, "?page=3&per_page=2")

  assert page1["pagination"] == {"page": 1, "per_page": 2, "total": 5, "total_pages": 3}
  assert len(page1["trades"]) == 2
  assert page3["pagination"]["page"] == 3
  assert len(page3["trades"]) == 1  # remainder


def test_trades_sorting_by_performance() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)  # +2R
    _trade(client, asset_id, "2024-02-10", 90.0)   # -1R
    _trade(client, asset_id, "2024-03-10", 130.0)  # +3R

    asc = _trades(client, "?sort_by=performance_r&sort_order=asc")
    desc = _trades(client, "?sort_by=performance_r&sort_order=desc")

  asc_perfs = [t["performance_r"] for t in asc["trades"]]
  desc_perfs = [t["performance_r"] for t in desc["trades"]]
  assert asc_perfs == [-1.0, 2.0, 3.0]
  assert desc_perfs == [3.0, 2.0, -1.0]


def test_trades_default_sort_is_trade_date_desc() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)
    _trade(client, asset_id, "2024-03-10", 110.0)
    _trade(client, asset_id, "2024-02-10", 130.0)

    data = _trades(client)

  dates = [t["trade_date"] for t in data["trades"]]
  assert dates == ["2024-03-10", "2024-02-10", "2024-01-10"]


def test_trades_respects_filters_and_missed_default() -> None:
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)
    _trade(client, asset_id, "2024-02-10", 130.0, missed_opportunity=True)

    default = _trades(client)
    included = _trades(client, "?include_missed=true")

  assert default["pagination"]["total"] == 1
  assert included["pagination"]["total"] == 2


# ---------------------------------------------------------------------------
# 16. Response envelope shape
# ---------------------------------------------------------------------------


def test_statistics_response_envelope_shape() -> None:
  with TestClient(app) as client:
    data = _stats(client)

  assert set(data.keys()) == {"statistics", "available_filters"}
  expected_stat_keys = {
    "total_trades", "winning_trades", "losing_trades", "breakeven_trades",
    "total_pnl", "avg_pnl", "win_rate", "avg_win", "avg_loss", "expectancy",
    "profit_factor", "avg_duration_hours", "winning_streak", "losing_streak",
    "best_trade", "worst_trade",
  }
  assert set(data["statistics"].keys()) == expected_stat_keys
  expected_filter_keys = {
    "assets", "directions", "timeframes", "tags", "emotions", "types", "date_range",
  }
  assert set(data["available_filters"].keys()) == expected_filter_keys


def test_invalid_int_list_returns_400() -> None:
  with TestClient(app) as client:
    resp = client.get("/api/analytics/statistics?asset_ids=abc")

  assert resp.status_code == 400
  assert resp.json()["error"] is not None


# ---------------------------------------------------------------------------
# Breakdowns helpers and tests
# ---------------------------------------------------------------------------


def _breakdowns(client: TestClient, query: str = "") -> dict:
  resp = client.get(f"/api/analytics/breakdowns{query}")
  assert resp.status_code == 200, resp.text
  body = resp.json()
  assert body["error"] is None
  return body["data"]


# 17. Empty dataset returns empty breakdowns.


def test_breakdowns_empty_dataset() -> None:
  """No trades → all breakdowns are empty / zero counts."""
  with TestClient(app) as client:
    data = _breakdowns(client)

  assert data["by_asset"] == []
  assert data["by_tag"] == []
  assert data["by_day_hour"] == {}
  # r_distribution must have all 14 buckets with count 0.
  assert len(data["r_distribution"]) == 14
  for bucket in data["r_distribution"]:
    assert bucket["count"] == 0
  assert data["cumulative_r"] == []


# 18. Mixed results — by_asset and by_tag correctness.


def test_breakdowns_by_asset_and_by_tag() -> None:
  """
  Two assets, two tags:
    a1: trade1 +2R (tag1), trade2 -1R (tag1, tag2)
    a2: trade3 +3R (tag2)

  by_asset expected:
    a1: total=2, winning=1, losing=1, breakeven=0, total_pnl=1.0, win_rate=50.0,
        avg_pnl=0.5, profit_factor=2.0
    a2: total=1, winning=1, losing=0, breakeven=0, total_pnl=3.0, win_rate=100.0,
        avg_pnl=3.0, profit_factor=None

  by_tag expected:
    tag1: total=2, winning=1, losing=1
    tag2: total=2, winning=2 (trade2 -1R loses → 1 win from trade3, 1 loss from trade2)
  """
  with TestClient(app) as client:
    a1 = _create_asset(client, name="EURUSD")
    a2 = _create_asset(client, name="GBPUSD")
    t1 = _create_tag(client, "Breakout")
    t2 = _create_tag(client, "Pullback")

    _trade(client, a1, "2024-01-10", 120.0, tag_ids=[t1])          # +2R
    _trade(client, a1, "2024-02-10", 90.0, tag_ids=[t1, t2])       # -1R
    _trade(client, a2, "2024-03-10", 130.0, tag_ids=[t2])          # +3R

    data = _breakdowns(client)

  by_asset = {item["asset_id"]: item for item in data["by_asset"]}
  a1_stats = by_asset[a1]
  assert a1_stats["asset_name"] == "EURUSD"
  assert a1_stats["total_trades"] == 2
  assert a1_stats["winning_trades"] == 1
  assert a1_stats["losing_trades"] == 1
  assert a1_stats["breakeven_trades"] == 0
  assert a1_stats["total_pnl"] == pytest.approx(1.0)
  assert a1_stats["win_rate"] == pytest.approx(50.0)
  assert a1_stats["avg_pnl"] == pytest.approx(0.5)
  assert a1_stats["profit_factor"] == pytest.approx(2.0)

  a2_stats = by_asset[a2]
  assert a2_stats["total_trades"] == 1
  assert a2_stats["winning_trades"] == 1
  assert a2_stats["profit_factor"] is None

  by_tag = {item["tag_id"]: item for item in data["by_tag"]}
  # tag1 has trade1 (+2R) and trade2 (-1R)
  t1_stats = by_tag[t1]
  assert t1_stats["tag_name"] == "Breakout"
  assert t1_stats["total_trades"] == 2
  assert t1_stats["winning_trades"] == 1
  assert t1_stats["losing_trades"] == 1

  # tag2 has trade2 (-1R) and trade3 (+3R) → 1 win, 1 loss
  t2_stats = by_tag[t2]
  assert t2_stats["tag_name"] == "Pullback"
  assert t2_stats["total_trades"] == 2
  assert t2_stats["winning_trades"] == 1
  assert t2_stats["losing_trades"] == 1


# 19. by_asset sorted by total_trades DESC, tie-break asset_name ASC.


def test_breakdowns_by_asset_sort_order() -> None:
  with TestClient(app) as client:
    a_apple = _create_asset(client, name="Apple")
    a_banana = _create_asset(client, name="Banana")
    a_cherry = _create_asset(client, name="Cherry")

    # Cherry: 1 trade; Apple + Banana: 2 trades each (tie → alphabetical)
    _trade(client, a_apple, "2024-01-10", 120.0)
    _trade(client, a_apple, "2024-02-10", 110.0)
    _trade(client, a_banana, "2024-01-15", 120.0)
    _trade(client, a_banana, "2024-02-15", 110.0)
    _trade(client, a_cherry, "2024-03-10", 120.0)

    data = _breakdowns(client)

  names = [item["asset_name"] for item in data["by_asset"]]
  # Apple and Banana tie at 2 trades each, then Cherry at 1
  assert names[0] in ("Apple", "Banana")
  assert names[1] in ("Apple", "Banana")
  assert names[0] < names[1]  # alphabetical for the tie
  assert names[2] == "Cherry"


# 20. by_tag: a trade with 2 tags counts in both groups.


def test_breakdowns_by_tag_multi_tag_trade() -> None:
  """A single trade with 2 tags must appear in both tag groups."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    t1 = _create_tag(client, "Momentum")
    t2 = _create_tag(client, "News")

    _trade(client, asset_id, "2024-01-10", 120.0, tag_ids=[t1, t2])  # +2R, both tags

    data = _breakdowns(client)

  by_tag = {item["tag_id"]: item for item in data["by_tag"]}
  assert t1 in by_tag
  assert t2 in by_tag
  assert by_tag[t1]["total_trades"] == 1
  assert by_tag[t2]["total_trades"] == 1
  assert by_tag[t1]["winning_trades"] == 1
  assert by_tag[t2]["winning_trades"] == 1


# 21. by_tag: archived (soft-deleted) tag still appears with its name.


def test_breakdowns_by_tag_includes_archived_tag() -> None:
  """A trade tagged with an archived tag must still appear in by_tag with its name."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    tag_id = _create_tag(client, "OldStrategy")
    _trade(client, asset_id, "2024-01-10", 120.0, tag_ids=[tag_id])  # +2R

    # Archive the tag (hide it from the selector without removing it).
    resp = client.put(f"/api/tags/{tag_id}", json={"is_active": False})
    assert resp.status_code == 200, resp.text

    data = _breakdowns(client)

  by_tag = {item["tag_id"]: item for item in data["by_tag"]}
  assert tag_id in by_tag
  assert by_tag[tag_id]["tag_name"] == "OldStrategy"
  assert by_tag[tag_id]["total_trades"] == 1


# 22. by_day_hour: Monday first; known date/time assertions.


def test_breakdowns_by_day_hour() -> None:
  """
  Trade on 2024-01-15T10:30:00 (Monday, hour=10) → appears under Monday/"10".
  Trade on 2024-01-16T14:00:00 (Tuesday, hour=14) → appears under Tuesday/"14".
  trade_date is set from the first activity date (Buy) — so pass the full datetime.
  """
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    # Monday 2024-01-15 10:30 — +2R
    _trade(client, asset_id, "2024-01-15T10:30:00", 120.0)
    # Tuesday 2024-01-16 14:00 — -1R
    _trade(client, asset_id, "2024-01-16T14:00:00", 90.0)

    data = _breakdowns(client)

  dh = data["by_day_hour"]

  # Monday is first key in the dict.
  keys = list(dh.keys())
  assert keys[0] == "Monday"

  assert "Monday" in dh
  assert "10" in dh["Monday"]
  monday_10 = dh["Monday"]["10"]
  assert monday_10["total_trades"] == 1
  assert monday_10["winning_trades"] == 1
  assert monday_10["total_pnl"] == pytest.approx(2.0)
  assert monday_10["win_rate"] == pytest.approx(100.0)

  assert "Tuesday" in dh
  assert "14" in dh["Tuesday"]
  tuesday_14 = dh["Tuesday"]["14"]
  assert tuesday_14["total_trades"] == 1
  assert tuesday_14["winning_trades"] == 0
  assert tuesday_14["total_pnl"] == pytest.approx(-1.0)
  assert tuesday_14["win_rate"] == pytest.approx(0.0)


# 23. by_day_hour: open trade (null perf) counted in total_trades but not winning.


def test_breakdowns_by_day_hour_open_trade() -> None:
  """An open trade (null performance_r) increments total_trades but not winning."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _open_trade(client, asset_id, "2024-01-15T09:00:00")  # Monday, hour=9

    data = _breakdowns(client)

  dh = data["by_day_hour"]
  assert "Monday" in dh
  assert "9" in dh["Monday"]
  cell = dh["Monday"]["9"]
  assert cell["total_trades"] == 1
  assert cell["winning_trades"] == 0
  assert cell["win_rate"] == pytest.approx(0.0)


# 24. r_distribution: correct bucket counts and overflow buckets.


def test_breakdowns_r_distribution_basic() -> None:
  """Four scored trades verify normal and overflow bucket assignment."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)   # +2R  → "2.0 to 2.5"
    _trade(client, asset_id, "2024-02-10", 90.0)    # -1R  → "-1.0 to -0.5"
    _trade(client, asset_id, "2024-03-10", 150.0)   # +5R  → "3.0+"
    _trade(client, asset_id, "2024-04-10", 50.0)    # -5R  → "< -3.0"

    data = _breakdowns(client)

  buckets = {b["bucket"]: b["count"] for b in data["r_distribution"]}

  assert len(data["r_distribution"]) == 14
  assert buckets["< -3.0"] == 1       # -5R outlier
  assert buckets["-1.0 to -0.5"] == 1  # -1R
  assert buckets["2.0 to 2.5"] == 1   # +2R
  assert buckets["3.0+"] == 1         # +5R outlier

  # All other buckets are zero.
  for b in data["r_distribution"]:
    if b["bucket"] not in {"< -3.0", "-1.0 to -0.5", "2.0 to 2.5", "3.0+"}:
      assert b["count"] == 0, f"Expected 0 for {b['bucket']}, got {b['count']}"


def test_breakdowns_r_distribution_boundary() -> None:
  """Verify half-open [min, max) convention at bucket boundaries."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    # exit=130 → perf_r = (130-100)/10 = +3.0 → lands in "3.0+" (>= 3.0, no upper bound)
    _trade(client, asset_id, "2024-01-10", 130.0)
    # exit=70 → perf_r = (70-100)/10 = -3.0 → lands in "-3.0 to -2.5" ([−3, −2.5))
    _trade(client, asset_id, "2024-02-10", 70.0)

    data = _breakdowns(client)

  buckets = {b["bucket"]: b["count"] for b in data["r_distribution"]}
  assert buckets["3.0+"] == 1
  assert buckets["< -3.0"] == 0
  assert buckets["-3.0 to -2.5"] == 1


def test_breakdowns_r_distribution_null_perf_excluded() -> None:
  """Open trades (null performance_r) must not appear in any bucket."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _open_trade(client, asset_id, "2024-01-10")

    data = _breakdowns(client)

  assert all(b["count"] == 0 for b in data["r_distribution"])


# 25. cumulative_r: chronological order and correct running totals.


def test_breakdowns_cumulative_r() -> None:
  """
  Three trades in date order: +2R, -1R, +3R.
  cumulative_r: 2.0, 1.0, 4.0.
  Open trade (null perf) is excluded.
  """
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    id1 = _trade(client, asset_id, "2024-01-10", 120.0)   # +2R
    id2 = _trade(client, asset_id, "2024-02-10", 90.0)    # -1R
    id3 = _trade(client, asset_id, "2024-03-10", 130.0)   # +3R
    _open_trade(client, asset_id, "2024-04-10")            # null perf, excluded

    data = _breakdowns(client)

  points = data["cumulative_r"]
  assert len(points) == 3
  assert points[0]["trade_id"] == id1
  assert points[0]["performance_r"] == pytest.approx(2.0)
  assert points[0]["cumulative_r"] == pytest.approx(2.0)
  assert points[1]["trade_id"] == id2
  assert points[1]["performance_r"] == pytest.approx(-1.0)
  assert points[1]["cumulative_r"] == pytest.approx(1.0)
  assert points[2]["trade_id"] == id3
  assert points[2]["performance_r"] == pytest.approx(3.0)
  assert points[2]["cumulative_r"] == pytest.approx(4.0)


# 26. Breakdowns respect the same filters as statistics.


def test_breakdowns_respect_filters() -> None:
  """asset_ids filter narrows breakdowns to the selected asset only."""
  with TestClient(app) as client:
    a1 = _create_asset(client, name="EURUSD")
    a2 = _create_asset(client, name="GBPUSD")
    _trade(client, a1, "2024-01-10", 120.0)  # +2R
    _trade(client, a2, "2024-02-10", 110.0)  # +1R

    data = _breakdowns(client, f"?asset_ids={a1}")

  assert len(data["by_asset"]) == 1
  assert data["by_asset"][0]["asset_id"] == a1
  assert len(data["cumulative_r"]) == 1
  assert data["cumulative_r"][0]["performance_r"] == pytest.approx(2.0)


def test_breakdowns_date_filter() -> None:
  """date_from / date_to filter applies before computing breakdowns."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)   # +2R — outside range
    _trade(client, asset_id, "2024-06-10", 110.0)   # +1R — inside range

    data = _breakdowns(client, "?date_from=2024-03-01&date_to=2024-09-01")

  assert len(data["by_asset"]) == 1
  assert data["by_asset"][0]["total_trades"] == 1
  assert data["cumulative_r"][0]["performance_r"] == pytest.approx(1.0)


# 27. include_missed=false default excludes missed trades; include_missed=true includes them.


def test_breakdowns_include_missed_default_false() -> None:
  """Missed trade excluded by default; included when include_missed=true."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    _trade(client, asset_id, "2024-01-10", 120.0)                           # +2R counted
    _trade(client, asset_id, "2024-02-10", 130.0, missed_opportunity=True)  # +3R excluded

    default_data = _breakdowns(client)
    included_data = _breakdowns(client, "?include_missed=true")

  assert default_data["by_asset"][0]["total_trades"] == 1
  assert included_data["by_asset"][0]["total_trades"] == 2


# 28. Response envelope shape.


def test_breakdowns_response_envelope_shape() -> None:
  with TestClient(app) as client:
    data = _breakdowns(client)

  assert set(data.keys()) == {"by_asset", "by_tag", "by_day_hour", "r_distribution", "cumulative_r"}
  # r_distribution has exactly 14 buckets (1 lower-overflow + 12 normal + 1 upper-overflow).
  assert len(data["r_distribution"]) == 14
  assert data["r_distribution"][0]["bucket"] == "< -3.0"
  assert data["r_distribution"][-1]["bucket"] == "3.0+"


# ---------------------------------------------------------------------------
# 29. Trades endpoint — tags and emotions on each row
# ---------------------------------------------------------------------------


def test_trades_includes_tags_and_emotions() -> None:
  """A trade row in /api/analytics/trades must include its tags and emotions."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    tag_id = _create_tag(client, "Breakout")
    emotion_id = _create_emotion(client, "Confident")

    trade_id = _trade(
      client,
      asset_id,
      "2024-01-10",
      120.0,
      tag_ids=[tag_id],
      emotion_ids=[emotion_id],
    )

    data = _trades(client)

  row = next(t for t in data["trades"] if t["id"] == trade_id)
  assert row["tags"] == [{"id": tag_id, "name": "Breakout"}]
  assert row["emotions"] == [{"id": emotion_id, "name": "Confident", "severity": "Good"}]


def test_trades_empty_tags_and_emotions_when_none() -> None:
  """A trade with no tags or emotions returns empty lists for both fields."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    trade_id = _trade(client, asset_id, "2024-01-10", 120.0)

    data = _trades(client)

  row = next(t for t in data["trades"] if t["id"] == trade_id)
  assert row["tags"] == []
  assert row["emotions"] == []


def test_trades_emotion_severity_propagated() -> None:
  """Emotion severity value (Good/Warning/Bad) is present on the trade row."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    # Create emotions with distinct severities.
    e_good = _create_emotion(client, "Confident")
    resp_warn = client.post(
      "/api/emotions",
      json={"name": "Anxious", "severity": "Warning", "category": "Emotional State"},
    )
    assert resp_warn.status_code == 201, resp_warn.text
    e_warning = resp_warn.json()["data"]["id"]
    resp_bad = client.post(
      "/api/emotions",
      json={"name": "Fearful", "severity": "Bad", "category": "Emotional State"},
    )
    assert resp_bad.status_code == 201, resp_bad.text
    e_bad = resp_bad.json()["data"]["id"]

    trade_id = _trade(
      client,
      asset_id,
      "2024-01-10",
      120.0,
      emotion_ids=[e_good, e_warning, e_bad],
    )

    data = _trades(client)

  row = next(t for t in data["trades"] if t["id"] == trade_id)
  by_name = {e["name"]: e for e in row["emotions"]}
  assert by_name["Confident"]["severity"] == "Good"
  assert by_name["Anxious"]["severity"] == "Warning"
  assert by_name["Fearful"]["severity"] == "Bad"


def test_trades_tags_and_emotions_sorted_by_name() -> None:
  """Tags and emotions on each trade row are sorted alphabetically by name."""
  with TestClient(app) as client:
    asset_id = _create_asset(client)
    t_z = _create_tag(client, "Zebra")
    t_a = _create_tag(client, "Alpha")
    e_z = _create_emotion(client, "Zen")
    resp_e_a = client.post(
      "/api/emotions",
      json={"name": "Angry", "severity": "Bad", "category": "Emotional State"},
    )
    assert resp_e_a.status_code == 201, resp_e_a.text
    e_a = resp_e_a.json()["data"]["id"]

    trade_id = _trade(
      client,
      asset_id,
      "2024-01-10",
      120.0,
      tag_ids=[t_z, t_a],
      emotion_ids=[e_z, e_a],
    )

    data = _trades(client)

  row = next(t for t in data["trades"] if t["id"] == trade_id)
  tag_names = [t["name"] for t in row["tags"]]
  emotion_names = [e["name"] for e in row["emotions"]]
  assert tag_names == sorted(tag_names)
  assert emotion_names == sorted(emotion_names)
