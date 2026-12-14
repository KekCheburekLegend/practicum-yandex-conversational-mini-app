import os
import secrets
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

# Unit tests only need a parseable PostgreSQL URL; integration tests override it.
os.environ.setdefault("POSTGRES_DB", "miniapp")
os.environ.setdefault("POSTGRES_USER", "miniapp")
os.environ.setdefault("POSTGRES_PASSWORD", "localdevpassword")
os.environ.setdefault("POSTGRES_PORT", "5432")

# Keep the optional AI layer off during tests even if a developer's .env enables
# it: unit tests use explicit fake clients and must never reach a provider.
os.environ.setdefault("AI_ENABLED", "false")
os.environ.setdefault("ENABLE_AGENT_COLLABORATION", "false")


@pytest.fixture()
def register_user():
    """Register and authenticate a fresh user on the given test client."""

    def _register(client, prefix: str = "user"):
        response = client.post(
            "/api/v1/auth/register",
            json={
                "username": f"{prefix}_{secrets.token_hex(4)}",
                "display_name": "Test User",
                "password": "test-password",
            },
        )
        assert response.status_code == 201, response.text
        return response

    return _register
