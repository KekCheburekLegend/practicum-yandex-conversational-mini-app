"""Version constants shared by every mini-app manifest.

Kept in a tiny module so app packages can build their manifest without
importing the registry implementation (which would create an import cycle).
"""

from __future__ import annotations

APP_VERSION = "1.0.0"
STATE_SCHEMA_VERSION = "1.0"

__all__ = ["APP_VERSION", "STATE_SCHEMA_VERSION"]
