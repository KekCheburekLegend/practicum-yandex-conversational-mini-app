import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

# Unit tests only need a parseable PostgreSQL URL; integration tests override it.
os.environ.setdefault("POSTGRES_DB", "miniapp")
os.environ.setdefault("POSTGRES_USER", "miniapp")
os.environ.setdefault("POSTGRES_PASSWORD", "localdevpassword")
os.environ.setdefault("POSTGRES_PORT", "5432")
