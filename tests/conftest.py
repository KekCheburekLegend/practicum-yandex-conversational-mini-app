import os
import sys
from pathlib import Path

# Importing SQLAlchemy models builds the engine URL.  Unit tests never connect,
# so deterministic local defaults are enough.
os.environ.setdefault("POSTGRES_DB", "miniapp")
os.environ.setdefault("POSTGRES_USER", "miniapp")
os.environ.setdefault("POSTGRES_PASSWORD", "localdevpassword")
os.environ.setdefault("POSTGRES_PORT", "5432")

BACKEND = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))
