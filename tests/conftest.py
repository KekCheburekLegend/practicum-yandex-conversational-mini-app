import os

from dotenv import find_dotenv, load_dotenv

# test_data_explorer imports backend.main, which creates a SQLAlchemy engine at
# import time even when integration tests are skipped. Load .env first, then
# provide syntactically valid defaults without overriding real settings.
load_dotenv(find_dotenv())
os.environ.setdefault("POSTGRES_DB", "mini_app_test")
os.environ.setdefault("POSTGRES_USER", "test")
os.environ.setdefault("POSTGRES_PASSWORD", "test")
os.environ.setdefault("POSTGRES_PORT", "5432")
