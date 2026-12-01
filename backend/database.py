"""PostgreSQL connection utilities and FastAPI database dependency."""

from contextlib import contextmanager
import os
from pathlib import Path
from typing import Any, Generator

from dotenv import load_dotenv
import psycopg

ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
load_dotenv(ENV_PATH)


def _create_connection() -> psycopg.Connection:
    database_url = (os.getenv("DATABASE_URL") or "").strip()
    if database_url:
        if database_url.startswith("postgres://"):
            database_url = database_url.replace("postgres://", "postgresql://", 1)
        return psycopg.connect(database_url)

    return psycopg.connect(
        host=os.getenv("DB_HOST", "localhost"),
        port=os.getenv("DB_PORT", "5432"),
        dbname=os.getenv("DB_NAME"),
        user=os.getenv("DB_USER"),
        password=os.getenv("DB_PASSWORD"),
    )


_legacy_conn: psycopg.Connection | None = None


def __getattr__(name: str) -> Any:
    """Lazily create the legacy `conn` attribute only when accessed."""
    global _legacy_conn
    if name == "conn":
        if _legacy_conn is None or _legacy_conn.closed:
            _legacy_conn = _create_connection()
        return _legacy_conn
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


@contextmanager
def get_connection() -> Generator[psycopg.Connection, None, None]:
    db_conn = _create_connection()
    try:
        yield db_conn
    except Exception:
        try:
            db_conn.rollback()
        except psycopg.Error:
            pass
        raise
    finally:
        db_conn.close()


def get_db() -> Generator[psycopg.Connection, None, None]:
    with get_connection() as db_conn:
        yield db_conn
