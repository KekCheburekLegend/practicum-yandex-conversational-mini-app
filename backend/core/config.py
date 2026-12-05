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
