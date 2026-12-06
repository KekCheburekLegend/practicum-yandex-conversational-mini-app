import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

# The integrated application builds SQLAlchemy engines while importing modules.
# Unit tests never connect, but a parseable PostgreSQL URL is required at import
# time when no local .env file is present.
os.environ.setdefault("POSTGRES_DB", "mini_app_studio")
os.environ.setdefault("POSTGRES_USER", "postgres")
os.environ.setdefault("POSTGRES_PASSWORD", "postgres")
os.environ.setdefault("POSTGRES_PORT", "5432")
