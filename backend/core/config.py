import os
from dotenv import load_dotenv, find_dotenv

load_dotenv(find_dotenv())

POSTGRES_DB = os.getenv("POSTGRES_DB")
POSTGRES_USER = os.getenv("POSTGRES_USER")
POSTGRES_PASSWORD = os.getenv("POSTGRES_PASSWORD")
POSTGRES_PORT = os.getenv("POSTGRES_PORT")
POSTGRES_HOST = os.getenv("POSTGRES_HOST", "localhost")
POSTGRES_URL = f'postgresql+asyncpg://{POSTGRES_USER}:{POSTGRES_PASSWORD}@{POSTGRES_HOST}:{POSTGRES_PORT}/{POSTGRES_DB}'

REDIS_HOST = os.getenv("REDIS_HOST", "localhost")
REDIS_PORT = os.getenv("REDIS_PORT", "6379")
REDIS_URL = os.getenv("REDIS_URL", f"redis://{REDIS_HOST}:{REDIS_PORT}")

# Optional RustFS profile (S3-compatible storage).
RUSTFS_ACCESS_KEY = os.getenv("RUSTFS_ACCESS_KEY")
RUSTFS_SECRET_KEY = os.getenv("RUSTFS_SECRET_KEY")
RUSTFS_HOST = os.getenv("RUSTFS_HOST", "localhost")
RUSTFS_PORT = os.getenv("RUSTFS_PORT", "9000")
RUSTFS_ENDPOINT_URL = os.getenv("RUSTFS_ENDPOINT_URL", f"http://{RUSTFS_HOST}:{RUSTFS_PORT}")
RUSTFS_BUCKET = os.getenv("RUSTFS_BUCKET", "mini-app-studio")
USE_S3 = os.getenv("USE_S3", "false").lower() == "true"


def _env_flag(name: str, default: str = "false") -> bool:
    return os.getenv(name, default).strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


# Опциональный ИИ-слой. Без ключа и без AI_ENABLED=true приложение работает
# в детерминированном режиме, а mini-app остаются доступны вручную.
AI_ENABLED = _env_flag("AI_ENABLED")
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
OPENAI_BASE_URL = os.getenv("OPENAI_BASE_URL", "")
OPENAI_MODEL = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
OPENAI_TEMPERATURE = _env_float("OPENAI_TEMPERATURE", 0.2)
OPENAI_MAX_TOKENS = _env_int("OPENAI_MAX_TOKENS", 1200)
OPENAI_TIMEOUT_SECONDS = _env_float("OPENAI_TIMEOUT_SECONDS", 30.0)
OPENAI_MAX_RETRIES = _env_int("OPENAI_MAX_RETRIES", 2)
AI_MAX_HISTORY_MESSAGES = _env_int("AI_MAX_HISTORY_MESSAGES", 20)
AI_SYSTEM_PROMPT = os.getenv("AI_SYSTEM_PROMPT", "")
# JSON-объект с дополнительными полями запроса провайдера. Для reasoning-моделей
# (например, Z.ai GLM) здесь можно отключить thinking.
AI_EXTRA_BODY = os.getenv("AI_EXTRA_BODY", "")
