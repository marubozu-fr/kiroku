import logging

import pytest
from fastapi.testclient import TestClient

from app.errors import BackupError
from app.main import app
from app.services import backup_service


def test_not_found_error_logs_warning(caplog: pytest.LogCaptureFixture) -> None:
  with caplog.at_level(logging.WARNING, logger="kiroku"):
    with TestClient(app) as client:
      response = client.get("/api/trades/999999")

  assert response.status_code == 404
  assert response.json() == {"data": None, "error": "Trade 999999 not found"}

  records = [r for r in caplog.records if r.name == "kiroku"]
  assert len(records) == 1
  message = records[0].getMessage()
  assert message == "GET /api/trades/999999 -> 404: Trade 999999 not found"
  assert records[0].levelname == "WARNING"


def test_validation_error_logs_warning(caplog: pytest.LogCaptureFixture) -> None:
  with caplog.at_level(logging.WARNING, logger="kiroku"):
    with TestClient(app) as client:
      response = client.get("/api/trades/statistics/not-a-year")

  assert response.status_code == 422
  body = response.json()
  assert set(body) == {"data", "error"}
  assert body["data"] is None
  assert isinstance(body["error"], str)

  records = [r for r in caplog.records if r.name == "kiroku"]
  assert len(records) == 1
  message = records[0].getMessage()
  assert "GET /api/trades/statistics/not-a-year -> 422:" in message
  assert message.endswith(f": {body['error']}")
  assert records[0].levelname == "WARNING"


def test_backup_error_logs_at_error_level(
  caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
  async def failing_backup() -> dict:
    raise BackupError("Backup failed")

  monkeypatch.setattr(backup_service, "create_backup", failing_backup)

  with caplog.at_level(logging.WARNING, logger="kiroku"):
    with TestClient(app) as client:
      response = client.post("/api/backup")

  assert response.status_code == 500
  assert response.json() == {"data": None, "error": "Backup failed"}

  records = [r for r in caplog.records if r.name == "kiroku"]
  assert len(records) == 1
  assert records[0].levelname == "ERROR"
  assert records[0].getMessage() == "POST /api/backup -> 500: Backup failed"
