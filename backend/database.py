"""PostgreSQL connection pool utilities and FastAPI database dependency."""

import atexit
from contextlib import contextmanager
import os
from pathlib import Path
import threading
from typing import Any, Generator

from dotenv import load_dotenv
import psycopg
from psycopg.conninfo import make_conninfo
from psycopg_pool import ConnectionPool

ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
load_dotenv(ENV_PATH)

_pool: ConnectionPool | None = None
_pool_lock = threading.Lock()


def _build_conninfo() -> str:
    """Build a PostgreSQL connection string from DATABASE_URL or DB_* env vars."""
    database_url = (os.getenv("DATABASE_URL") or "").strip()
    if database_url:
        if database_url.startswith("postgres://"):
            database_url = database_url.replace("postgres://", "postgresql://", 1)
        return database_url

    params: dict[str, Any] = {
        "host": os.getenv("DB_HOST", "localhost"),
        "port": os.getenv("DB_PORT", "5432"),
    }
    if db_name := os.getenv("DB_NAME"):
        params["dbname"] = db_name
    if db_user := os.getenv("DB_USER"):
        params["user"] = db_user
    if db_password := os.getenv("DB_PASSWORD"):
        params["password"] = db_password
    return make_conninfo(**params)


def _get_pool() -> ConnectionPool:
    """Lazily initialize and return the process-wide PostgreSQL connection pool."""
    global _pool
    if _pool is None or _pool.closed:
        with _pool_lock:
            if _pool is None or _pool.closed:
                pool = ConnectionPool(
                    conninfo=_build_conninfo(),
                    min_size=1,
                    max_size=10,
                    open=True,
                    kwargs={"prepare_threshold": None},
                )
                try:
                    pool.wait(timeout=10.0)
                except Exception:
                    pool.close()
                    raise
                _pool = pool
    return _pool


def close_pool() -> None:
    """Close the PostgreSQL connection pool cleanly on application shutdown."""
    global _pool
    with _pool_lock:
        if _pool is not None:
            if not _pool.closed:
                _pool.close()
            _pool = None


atexit.register(close_pool)


def _create_connection() -> psycopg.Connection:
    """Create a standalone PostgreSQL connection for legacy callers."""
    return psycopg.connect(_build_conninfo(), prepare_threshold=None)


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
    """Borrow a pooled PostgreSQL connection and roll back cleanly on error."""
    pool = _get_pool()
    with pool.connection() as db_conn:
        try:
            yield db_conn
        except Exception:
            try:
                db_conn.rollback()
            except psycopg.Error:
                pass
            raise


def get_db() -> Generator[psycopg.Connection, None, None]:
    """FastAPI dependency yielding a pooled PostgreSQL connection per request."""
    with get_connection() as db_conn:
        yield db_conn
