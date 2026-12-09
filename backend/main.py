from collections import deque
from contextlib import asynccontextmanager
import datetime
import io
import ipaddress
import json
import logging
import os
from pathlib import Path
import re
import secrets
import threading
import time
from typing import Annotated, Any, Literal
from urllib.parse import urlparse
import warnings
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import bcrypt
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
import psycopg
from psycopg import Error
from psycopg.errors import UniqueViolation
from pydantic import BaseModel, Field
import qrcode
import webauthn
from webauthn.helpers import (
    base64url_to_bytes,
    bytes_to_base64url,
    options_to_json,
)
from webauthn.helpers.exceptions import (
    InvalidAuthenticationResponse,
    InvalidRegistrationResponse,
    WebAuthnException,
)
from webauthn.helpers.structs import (
    AuthenticatorAttachment,
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    UserVerificationRequirement,
)

try:
    from database import close_pool, get_db
except ImportError:
    from backend.database import close_pool, get_db

ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
load_dotenv(ENV_PATH)

ALLOWED_JWT_ALGORITHMS = {"HS256", "HS384", "HS512"}
SECRET_KEY = os.getenv("SECRET_KEY")
ALGORITHM = os.getenv("ALGORITHM")
if SECRET_KEY is None or ALGORITHM is None:
    raise RuntimeError("SECRET_KEY or ALGORITHM not found in environment")
ALGORITHM = ALGORITHM.strip().upper()
if ALGORITHM not in ALLOWED_JWT_ALGORITHMS:
    raise ValueError(
        f"Unsupported JWT ALGORITHM {ALGORITHM!r}; expected one of {sorted(ALLOWED_JWT_ALGORITHMS)}"
    )
_app_env = (os.getenv("APP_ENV") or os.getenv("ENVIRONMENT") or "").strip().lower()
if len(SECRET_KEY.strip()) < 16 and _app_env not in {"dev", "development", "local", "test"}:
    warnings.warn(
        "SECRET_KEY is shorter than 16 characters; configure a strong random secret in production.",
        RuntimeWarning,
        stacklevel=2,
    )
logger = logging.getLogger("smart_presence")

DEFAULT_CORS_ORIGINS = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
]
_env_origins = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", "").split(",")
    if origin.strip()
]
CORS_ORIGINS = list(dict.fromkeys(DEFAULT_CORS_ORIGINS + _env_origins))
CORS_ORIGIN_REGEX = os.getenv("CORS_ORIGIN_REGEX") or None

QR_DIR = Path(__file__).resolve().parent / "qr_codes"
QR_DIR.mkdir(exist_ok=True)

@asynccontextmanager
async def lifespan(_: FastAPI):
    """Close the database connection pool cleanly when the app shuts down."""
    yield
    close_pool()


app = FastAPI(title="Smart Presence API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_origin_regex=CORS_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

bearer_verify = HTTPBearer()


class LoginRequest(BaseModel):

    role: Annotated[
        str, Field(..., description="Select Role", examples=["faculty", "student"])
    ]
    login_id: Annotated[str, Field(..., description="Enter your login id")]
    password: Annotated[str, Field(..., description="Enter the password")]


class ChangePasswordRequest(BaseModel):
    """Request payload for updating the authenticated user's password."""

    current_password: str
    new_password: str


class OverrideAttendanceRequest(BaseModel):
    """Request payload for manual faculty attendance override."""

    enrollment_no: Annotated[
        str, Field(..., min_length=1, description="Student enrollment number")
    ]
    status: Literal["PRESENT", "ABSENT"]


class BiometricRegisterVerifyRequest(BaseModel):
    """Request payload to verify and store a newly enrolled WebAuthn passkey."""

    challenge_id: int
    credential: dict[str, Any]
    device_label: Annotated[str | None, Field(default=None, max_length=100)]


class StartSessionRequest(BaseModel):
    """Optional BLE classroom proximity configuration when starting a session."""

    ble_required: bool = False
    ble_strict: bool = False
    ble_beacon_name: Annotated[str | None, Field(default=None, max_length=100)] = None
    ble_service_uuid: Annotated[str | None, Field(default=None, max_length=64)] = None


class BleProofPayload(BaseModel):
    """Client-reported BLE proximity verification payload."""

    verified: bool = False
    device_name: str | None = None
    device_id: str | None = None
    service_uuid: str | None = None
    rssi: int | None = Field(default=None, ge=-127, le=20)
    beacon_payload: str | None = Field(default=None, max_length=128)
    supported: bool = True


class BiometricMarkRequest(BaseModel):
    """WebAuthn assertion and optional BLE proximity payload when marking attendance."""

    challenge_id: int | None = None
    credential: dict[str, Any] | None = None
    ble_proof: BleProofPayload | None = None


_runtime_tables_ready = False
_runtime_tables_lock = threading.Lock()


def _ensure_runtime_tables(db: psycopg.Connection) -> None:
    """Create WebAuthn tables and apply idempotent schema updates once per process."""
    global _runtime_tables_ready
    if _runtime_tables_ready:
        return
    with _runtime_tables_lock:
        if _runtime_tables_ready:
            return
        cursor = db.cursor()
        try:
            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS student_passkeys (
                    passkey_id SERIAL PRIMARY KEY,
                    enrollment_no varchar(20) NOT NULL REFERENCES students(enrollment_no) ON DELETE CASCADE,
                    credential_id text NOT NULL UNIQUE,
                    public_key bytea NOT NULL,
                    sign_count integer NOT NULL DEFAULT 0,
                    rp_id varchar(255) NOT NULL,
                    device_label varchar(100),
                    created_at timestamptz NOT NULL DEFAULT NOW()
                );
                """
            )
            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS webauthn_challenges (
                    challenge_id SERIAL PRIMARY KEY,
                    enrollment_no varchar(20) NOT NULL REFERENCES students(enrollment_no) ON DELETE CASCADE,
                    purpose varchar(20) NOT NULL,
                    challenge bytea NOT NULL,
                    rp_id varchar(255) NOT NULL,
                    origin varchar(255) NOT NULL,
                    expires_at timestamptz NOT NULL,
                    used boolean NOT NULL DEFAULT FALSE
                );
                """
            )
            cursor.execute(
                """
                DELETE FROM public.student_passkeys a
                USING public.student_passkeys b
                WHERE a.passkey_id < b.passkey_id
                  AND a.enrollment_no = b.enrollment_no
                  AND a.rp_id = b.rp_id;
                """
            )
            cursor.execute(
                """
                CREATE UNIQUE INDEX IF NOT EXISTS student_passkeys_one_per_student_rp_idx
                ON public.student_passkeys (enrollment_no, rp_id);
                """
            )
            cursor.execute(
                """
                ALTER TABLE public.attendance_session
                    ADD COLUMN IF NOT EXISTS ble_required boolean NOT NULL DEFAULT FALSE;
                """
            )
            cursor.execute(
                """
                ALTER TABLE public.attendance_session
                    ADD COLUMN IF NOT EXISTS ble_strict boolean NOT NULL DEFAULT FALSE;
                """
            )
            cursor.execute(
                """
                ALTER TABLE public.attendance_session
                    ADD COLUMN IF NOT EXISTS ble_beacon_name character varying(100);
                """
            )
            cursor.execute(
                """
                ALTER TABLE public.attendance_session
                    ADD COLUMN IF NOT EXISTS ble_service_uuid character varying(64);
                """
            )
            cursor.execute(
                """
                ALTER TABLE public.attendance
                    ADD COLUMN IF NOT EXISTS ble_verified boolean NOT NULL DEFAULT FALSE;
                """
            )
            cursor.execute(
                """
                ALTER TABLE public.attendance
                    ADD COLUMN IF NOT EXISTS ble_device_name character varying(100);
                """
            )
            cursor.execute(
                """
                ALTER TABLE public.attendance
                    ADD COLUMN IF NOT EXISTS ble_rssi integer;
                """
            )
            cursor.execute(
                """
                ALTER TABLE public.faculty
                    ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
                """
            )
            cursor.execute(
                """
                ALTER TABLE public.students
                    ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
                """
            )
            db.commit()
            _runtime_tables_ready = True
        except Error:
            db.rollback()
            raise
        finally:
            cursor.close()


def _validate_ble_proximity(
    *,
    ble_required: bool,
    ble_strict: bool,
    ble_beacon_name: str | None,
    ble_service_uuid: str | None,
    ble_proof: BleProofPayload | None,
) -> tuple[bool, str | None, int | None]:
    """Validate BLE proximity proof against session settings and return (verified, device_name, rssi)."""
    if not ble_required:
        return False, None, None

    verified = bool(ble_proof is not None and ble_proof.verified)
    if ble_strict and not verified:
        raise HTTPException(
            status_code=403,
            detail="BLE classroom proximity verification is required for this session.",
        )
    if not verified or ble_proof is None:
        return False, None, None

    expected_beacon = (ble_beacon_name or "").strip().lower()
    if expected_beacon:
        actual_device = (ble_proof.device_name or "").strip().lower()
        matches_beacon = bool(
            actual_device
            and (
                actual_device == expected_beacon
                or (len(expected_beacon) >= 3 and expected_beacon in actual_device)
            )
        )
        if not matches_beacon:
            raise HTTPException(
                status_code=403,
                detail="Detected Bluetooth device does not match this classroom's BLE beacon.",
            )

    expected_uuid = (ble_service_uuid or "").strip().lower()
    if expected_uuid:
        actual_uuid = (ble_proof.service_uuid or "").strip().lower()
        if actual_uuid != expected_uuid:
            raise HTTPException(
                status_code=403,
                detail="Detected Bluetooth device does not match this classroom's BLE service.",
            )

    if ble_proof.beacon_payload is not None:
        cleaned_payload = ble_proof.beacon_payload.strip()
        if cleaned_payload and cleaned_payload != "SmartPresence-BLE":
            raise HTTPException(
                status_code=403,
                detail="Detected Bluetooth device returned an invalid Smart Presence beacon payload.",
            )

    device_name = (ble_proof.device_name or "").strip()[:100] or None
    return True, device_name, ble_proof.rssi


def _resolve_webauthn_context(request: Request) -> tuple[str, str]:
    """Validate the request Origin (or WEBAUTHN_ORIGIN fallback) and derive (origin, rp_id)."""
    raw_origin = (
        request.headers.get("origin") or os.getenv("WEBAUTHN_ORIGIN") or ""
    ).strip()
    origin = raw_origin.rstrip("/")
    if not origin:
        raise HTTPException(
            status_code=400, detail="Missing Origin header for WebAuthn"
        )

    parsed = urlparse(origin)
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.path
        or parsed.query
        or parsed.fragment
        or parsed.username
        or parsed.password
    ):
        raise HTTPException(
            status_code=400, detail="Invalid Origin header for WebAuthn"
        )

    is_localhost_http = parsed.scheme == "http" and parsed.hostname == "localhost"
    is_secure_scheme = parsed.scheme == "https" or (
        parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1")
    )
    matches_cors = (
        origin in CORS_ORIGINS
        or "*" in CORS_ORIGINS
        or bool(CORS_ORIGIN_REGEX and re.fullmatch(CORS_ORIGIN_REGEX, origin))
        or is_localhost_http
    )
    if not (is_secure_scheme and matches_cors):
        raise HTTPException(
            status_code=400, detail="Origin is not allowed for WebAuthn"
        )

    rp_id = (os.getenv("WEBAUTHN_RP_ID") or "").strip() or parsed.hostname
    try:
        ipaddress.ip_address(rp_id)
    except ValueError:
        pass
    else:
        raise HTTPException(
            status_code=400,
            detail="WebAuthn requires a domain name or localhost (not an IP address)",
        )

    return origin, rp_id


def _fetch_valid_challenge(
    cursor: psycopg.Cursor[Any],
    *,
    challenge_id: int,
    enrollment_no: str,
    purpose: str,
    rp_id: str,
    origin: str,
    error_status: int,
    error_detail: str,
) -> bytes:
    """Lock and validate an unused, unexpired WebAuthn challenge for the student."""
    cursor.execute(
        """
        SELECT challenge, rp_id, origin, expires_at, used
        FROM webauthn_challenges
        WHERE challenge_id = %s
          AND enrollment_no = %s
          AND purpose = %s
        FOR UPDATE;
        """,
        (challenge_id, enrollment_no, purpose),
    )
    row = cursor.fetchone()
    if row is None:
        raise HTTPException(status_code=error_status, detail=error_detail)

    stored_challenge, stored_rp_id, stored_origin, expires_at, used = row
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=datetime.timezone.utc)
    now_utc = datetime.datetime.now(datetime.timezone.utc)
    if (
        used
        or expires_at <= now_utc
        or stored_rp_id != rp_id
        or stored_origin != origin
    ):
        raise HTTPException(status_code=error_status, detail=error_detail)
    return bytes(stored_challenge)


def _now_in_app_tz() -> datetime.datetime:
    """Return the current datetime in the configured classroom timezone."""
    tz_name = (os.getenv("APP_TIMEZONE") or "Asia/Kolkata").strip() or "Asia/Kolkata"
    try:
        tz = ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        tz = datetime.timezone.utc
    return datetime.datetime.now(tz)


def _format_hhmm(value: datetime.time | None) -> str | None:
    return value.strftime("%H:%M") if value is not None else None


def _format_ampm(value: datetime.time | None) -> str | None:
    return value.strftime("%I:%M %p") if value is not None else None


def _verify_password(plain_password: str, password_hash: str | None) -> bool:
    if not password_hash:
        return False
    try:
        return bcrypt.checkpw(
            plain_password.encode("utf-8"),
            password_hash.encode("utf-8"),
        )
    except ValueError:
        return False


_RATE_LIMIT_MAX_BUCKETS = 4096
_rate_limit_lock = threading.Lock()
_rate_limit_buckets: dict[tuple[str, str], deque[float]] = {}
_rate_limit_windows: dict[tuple[str, str], int] = {}


def _is_rate_limit_enabled() -> bool:
    """Return whether in-memory sliding-window rate limiting is enabled."""
    return os.getenv("RATE_LIMIT_ENABLED", "true").strip().lower() != "false"


def _get_client_ip(request: Request) -> str:
    """Extract client IP address preferring trusted proxy headers over socket metadata."""
    cf_connecting_ip = (request.headers.get("cf-connecting-ip") or "").strip()
    if cf_connecting_ip:
        return cf_connecting_ip
    forwarded_for = (request.headers.get("x-forwarded-for") or "").strip()
    if forwarded_for:
        forwarded_parts = [
            part.strip() for part in forwarded_for.split(",") if part.strip()
        ]
        if forwarded_parts:
            return forwarded_parts[-1]
    real_ip = (request.headers.get("x-real-ip") or "").strip()
    if real_ip:
        return real_ip
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _sweep_rate_limit_buckets(now: float, default_window: int) -> None:
    """Prune expired rate-limit buckets and bound total active bucket count."""
    for k in list(_rate_limit_buckets.keys()):
        dq = _rate_limit_buckets[k]
        k_cutoff = now - _rate_limit_windows.get(k, default_window)
        while dq and dq[0] <= k_cutoff:
            dq.popleft()
        if not dq:
            del _rate_limit_buckets[k]
            _rate_limit_windows.pop(k, None)
    while len(_rate_limit_buckets) > _RATE_LIMIT_MAX_BUCKETS:
        oldest_key = min(
            _rate_limit_buckets,
            key=lambda k: _rate_limit_buckets[k][-1] if _rate_limit_buckets[k] else 0.0,
        )
        del _rate_limit_buckets[oldest_key]
        _rate_limit_windows.pop(oldest_key, None)


def _check_rate_limit(
    bucket: str, key: str, limit: int, window_seconds: int
) -> None:
    """Enforce a thread-safe sliding-window rate limit for `(bucket, key)`."""
    if not _is_rate_limit_enabled():
        return
    now = time.monotonic()
    cutoff = now - window_seconds
    bucket_key = (bucket, key)
    with _rate_limit_lock:
        timestamps = _rate_limit_buckets.get(bucket_key)
        if timestamps is not None:
            while timestamps and timestamps[0] <= cutoff:
                timestamps.popleft()
            if not timestamps:
                del _rate_limit_buckets[bucket_key]
                _rate_limit_windows.pop(bucket_key, None)
                timestamps = None
        if timestamps is not None and len(timestamps) >= limit:
            raise HTTPException(
                status_code=429,
                detail="Too many requests. Please wait a moment and try again.",
            )
        if len(_rate_limit_buckets) > _RATE_LIMIT_MAX_BUCKETS:
            _sweep_rate_limit_buckets(now, window_seconds)
        if timestamps is None:
            timestamps = deque()
            _rate_limit_buckets[bucket_key] = timestamps
        _rate_limit_windows[bucket_key] = window_seconds
        timestamps.append(now)


def _prune_stale_challenges(cursor: psycopg.Cursor[Any]) -> None:
    """Delete WebAuthn challenges that expired more than one hour ago."""
    cursor.execute(
        "DELETE FROM webauthn_challenges WHERE expires_at < NOW() - INTERVAL '1 hour';"
    )


def _create_access_token(
    role: str, user_id: int | str, token_version: int
) -> str:
    """Mint a signed 12-hour JWT embedding role, identity, and token_version (`tv`)."""
    exp = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=12)
    if role == "faculty":
        token_payload: dict[str, Any] = {
            "faculty_id": int(user_id),
            "role": "faculty",
            "tv": int(token_version),
            "exp": exp,
        }
    else:
        token_payload = {
            "enrollment_no": str(user_id),
            "role": "student",
            "tv": int(token_version),
            "exp": exp,
        }
    return jwt.encode(
        token_payload,
        SECRET_KEY,  # type: ignore[arg-type]
        algorithm=ALGORITHM,  # type: ignore[arg-type]
    )


def jwt_auth(
    authorization: HTTPAuthorizationCredentials = Depends(bearer_verify),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Decode JWT, verify signature/expiration, and enforce DB-backed token_version revocation."""
    try:
        payload = jwt.decode(
            authorization.credentials,
            SECRET_KEY,  # type: ignore[arg-type]
            algorithms=[ALGORITHM],  # type: ignore[list-item]
        )
    except JWTError:
        raise HTTPException(status_code=401, detail="Unauthorized")

    role = payload.get("role")
    if role in ("faculty", "student"):
        _ensure_runtime_tables(db)
        cursor = db.cursor()
        try:
            if role == "faculty":
                raw_fid = payload.get("faculty_id")
                if raw_fid is None or isinstance(raw_fid, bool):
                    raise HTTPException(status_code=401, detail="Unauthorized")
                try:
                    fid = int(raw_fid)
                except (TypeError, ValueError) as exc:
                    raise HTTPException(status_code=401, detail="Unauthorized") from exc
                cursor.execute(
                    "SELECT COALESCE(token_version, 1) FROM faculty WHERE faculty_id = %s;",
                    (fid,),
                )
            else:
                enrollment_no = payload.get("enrollment_no")
                if not isinstance(enrollment_no, str) or not enrollment_no.strip():
                    raise HTTPException(status_code=401, detail="Unauthorized")
                cursor.execute(
                    "SELECT COALESCE(token_version, 1) FROM students WHERE enrollment_no = %s;",
                    (enrollment_no,),
                )
            row = cursor.fetchone()
        finally:
            cursor.close()

        if row is None:
            raise HTTPException(status_code=401, detail="Unauthorized")

        db_tv = int(row[0])
        token_tv = payload.get("tv")
        if token_tv is None:
            if db_tv > 1:
                raise HTTPException(
                    status_code=401,
                    detail="Session invalidated. Please sign in again.",
                )
        else:
            try:
                parsed_tv = int(token_tv) if not isinstance(token_tv, bool) else -1
            except (TypeError, ValueError):
                parsed_tv = -1
            if parsed_tv != db_tv:
                raise HTTPException(
                    status_code=401,
                    detail="Session invalidated. Please sign in again.",
                )

    return payload


def require_faculty(payload: dict[str, Any] = Depends(jwt_auth)) -> dict[str, Any]:
    if payload.get("role") != "faculty" or payload.get("faculty_id") is None:
        raise HTTPException(
            status_code=403, detail="not allowed to perform this action"
        )
    return payload


def require_student(payload: dict[str, Any] = Depends(jwt_auth)) -> dict[str, Any]:
    if payload.get("role") != "student" or not payload.get("enrollment_no"):
        raise HTTPException(
            status_code=403, detail="not allowed to perform this action"
        )
    return payload


def _build_session_dict(row: tuple[Any, ...]) -> dict[str, Any]:
    return {
        "session_id": int(row[0]),
        "assignment_id": int(row[1]),
        "session_token": row[2],
        "session_date": str(row[3]),
        "started_at": _format_hhmm(row[4]),
        "closed_at": _format_hhmm(row[5]),
        "status": row[6],
        "subject_id": row[7],
        "subject_name": row[8],
        "branch": row[9],
        "section": row[10],
        "lab_batch": row[11],
        "room_no": row[12],
        "present": int(row[13]),
        "absent": int(row[14]),
        "total_eligible": int(row[15]),
        "ble_required": bool(row[16]) if len(row) > 16 else False,
        "ble_strict": bool(row[17]) if len(row) > 17 else False,
        "ble_beacon_name": row[18] if len(row) > 18 else None,
        "ble_service_uuid": row[19] if len(row) > 19 else None,
    }


@app.get("/")
def home() -> dict[str, str]:
    return {"message": "Welcome to home-page of smart_presence backend"}


@app.get("/health")
def health(db: psycopg.Connection = Depends(get_db)) -> dict[str, str]:
    """Verify API and PostgreSQL database connectivity."""
    cursor = None
    try:
        cursor = db.cursor()
        cursor.execute("SELECT 1;")
        row = cursor.fetchone()
        if not row or row[0] != 1:
            raise HTTPException(status_code=503, detail="Database unavailable")
        return {"status": "ok", "database": "connected"}
    except Error as exc:
        try:
            db.rollback()
        except Error:
            pass
        raise HTTPException(status_code=503, detail="Database unavailable") from exc
    finally:
        if cursor is not None:
            cursor.close()


@app.get("/students/count")
def count(db: psycopg.Connection = Depends(get_db)) -> dict[str, int]:
    cursor = db.cursor()
    try:
        cursor.execute("SELECT COUNT(roll_no) FROM students;")
        result = cursor.fetchone()
        return {"count": int(result[0]) if result else 0}
    finally:
        cursor.close()


@app.post("/auth/login")
def login(
    request: LoginRequest,
    http_request: Request,
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    request.role = request.role.strip().lower()
    role = request.role
    login_id = request.login_id.strip()
    identifier = login_id.lower()
    client_ip = _get_client_ip(http_request)
    _check_rate_limit("login_ip", client_ip, 60, 60)
    _check_rate_limit(
        "auth_login",
        f"{client_ip}:{role}:{identifier}",
        20,
        60,
    )
    _ensure_runtime_tables(db)
    if role == "faculty":
        cursor = db.cursor()
        try:
            cursor.execute(
                """
                SELECT faculty_id, teacher_name, email, password_hash, COALESCE(token_version, 1)
                FROM faculty
                WHERE LOWER(email) = LOWER(%s);
                """,
                (login_id,),
            )
            result = cursor.fetchone()
        finally:
            cursor.close()

        if result is None or not _verify_password(request.password, result[3]):
            raise HTTPException(status_code=401, detail="Invalid email or password")

        faculty_id = int(result[0])
        token = _create_access_token("faculty", faculty_id, int(result[4]))
        return {
            "message": "welcome to faculty login page",
            "role": "faculty",
            "faculty_id": faculty_id,
            "teacher_name": result[1],
            "email": result[2],
            "access_token": token,
        }

    if role == "student":
        cursor = db.cursor()
        try:
            cursor.execute(
                """
                SELECT enrollment_no, student_name, password_hash, COALESCE(token_version, 1)
                FROM students
                WHERE LOWER(enrollment_no) = LOWER(%s);
                """,
                (login_id,),
            )
            result = cursor.fetchone()
        finally:
            cursor.close()

        if result is None or not _verify_password(request.password, result[2]):
            raise HTTPException(
                status_code=401, detail="Invalid login ID or password"
            )

        token = _create_access_token("student", result[0], int(result[3]))
        return {
            "message": "welcome to student login page",
            "role": "student",
            "enrollment_no": result[0],
            "student_name": result[1],
            "access_token": token,
        }

    raise HTTPException(status_code=400, detail="Invalid role")


_PASSWORD_CHANGE_QUERIES: dict[str, tuple[str, str]] = {
    "faculty": (
        "SELECT password_hash FROM faculty WHERE faculty_id = %s FOR UPDATE;",
        "UPDATE faculty SET password_hash = %s, token_version = COALESCE(token_version, 1) + 1 WHERE faculty_id = %s RETURNING token_version;",
    ),
    "student": (
        "SELECT password_hash FROM students WHERE enrollment_no = %s FOR UPDATE;",
        "UPDATE students SET password_hash = %s, token_version = COALESCE(token_version, 1) + 1 WHERE enrollment_no = %s RETURNING token_version;",
    ),
}


@app.post("/auth/change-password")
def change_password(
    body: ChangePasswordRequest,
    payload: dict[str, Any] = Depends(jwt_auth),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, str]:
    """Verify current password, update hash, increment token_version, and return fresh JWT."""
    role = payload.get("role")
    if role == "faculty" and payload.get("faculty_id") is not None:
        user_id: int | str = int(payload["faculty_id"])
    elif role == "student" and payload.get("enrollment_no"):
        user_id = str(payload["enrollment_no"])
    else:
        raise HTTPException(status_code=403, detail="not allowed to perform this action")

    _check_rate_limit("auth_change_password", f"{role}:{user_id}", 10, 60)

    if len(body.current_password.encode("utf-8")) > 72:
        raise HTTPException(
            status_code=400,
            detail="Current password is incorrect.",
        )
    if not body.new_password.strip():
        raise HTTPException(
            status_code=400,
            detail="New password cannot be blank or whitespace only.",
        )
    if len(body.new_password) < 8:
        raise HTTPException(
            status_code=400,
            detail="New password must be at least 8 characters long.",
        )
    if len(body.new_password.encode("utf-8")) > 72:
        raise HTTPException(
            status_code=400,
            detail="New password must be 72 UTF-8 bytes or fewer.",
        )
    if body.new_password == body.current_password:
        raise HTTPException(
            status_code=400,
            detail="New password must be different from your current password.",
        )

    select_sql, update_sql = _PASSWORD_CHANGE_QUERIES[role]
    cursor = db.cursor()
    try:
        cursor.execute(select_sql, (user_id,))
        row = cursor.fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="User not found")

        if not _verify_password(body.current_password, row[0]):
            raise HTTPException(
                status_code=400, detail="Current password is incorrect."
            )

        new_hash = bcrypt.hashpw(
            body.new_password.encode("utf-8"), bcrypt.gensalt()
        ).decode("utf-8")
        cursor.execute(update_sql, (new_hash, user_id))
        updated_row = cursor.fetchone()
        new_tv = int(updated_row[0]) if updated_row else 2
        db.commit()
        new_token = _create_access_token(role, user_id, new_tv)
        return {
            "message": "Password updated successfully.",
            "access_token": new_token,
        }
    except HTTPException:
        db.rollback()
        raise
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.get("/protected")
def protected(payload: dict[str, Any] = Depends(jwt_auth)) -> dict[str, Any]:
    return payload


@app.get("/faculty/me")
def get_faculty_me(
    payload: dict[str, Any] = Depends(require_faculty),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT faculty_id, teacher_name, email
            FROM faculty
            WHERE faculty_id = %s;
            """,
            (payload["faculty_id"],),
        )
        row = cursor.fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Faculty not found")
        return {
            "faculty_id": int(row[0]),
            "teacher_name": row[1],
            "email": row[2],
        }
    finally:
        cursor.close()


@app.get("/faculty/assignments")
def get_faculty_assignments(
    payload: dict[str, Any] = Depends(require_faculty),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, list[dict[str, Any]]]:
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT
                ta.assignment_id,
                ta.subject_id,
                sub.subject_name,
                ta.class_id,
                c.branch,
                c.section,
                ta.lab_batch,
                ta.class_day,
                ta.start_time,
                ta.end_time,
                ta.room_no,
                COUNT(st.enrollment_no) AS enrolled
            FROM teaching_assignment ta
            JOIN subjects sub ON sub.subject_id = ta.subject_id
            JOIN classes c ON c.class_id = ta.class_id
            LEFT JOIN students st
                ON st.class_id = ta.class_id
               AND (ta.lab_batch IS NULL OR st.lab_batch = ta.lab_batch)
            WHERE ta.faculty_id = %s
            GROUP BY
                ta.assignment_id,
                ta.subject_id,
                sub.subject_name,
                ta.class_id,
                c.branch,
                c.section,
                ta.lab_batch,
                ta.class_day,
                ta.start_time,
                ta.end_time,
                ta.room_no
            ORDER BY ta.assignment_id ASC;
            """,
            (payload["faculty_id"],),
        )
        rows = cursor.fetchall()
        return {
            "assignments": [
                {
                    "assignment_id": int(row[0]),
                    "subject_id": row[1],
                    "subject_name": row[2],
                    "class_id": int(row[3]),
                    "branch": row[4],
                    "section": row[5],
                    "lab_batch": row[6],
                    "class_day": row[7],
                    "start_time": _format_hhmm(row[8]),
                    "end_time": _format_hhmm(row[9]),
                    "room_no": row[10],
                    "enrolled": int(row[11]),
                }
                for row in rows
            ]
        }
    finally:
        cursor.close()


@app.get("/faculty/classes/{class_id}/students")
def get_faculty_class_students(
    class_id: int,
    assignment_id: int | None = None,
    payload: dict[str, Any] = Depends(require_faculty),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    """List students in an assigned class with biometric status and faculty-scoped attendance stats."""
    _ensure_runtime_tables(db)
    faculty_id = payload["faculty_id"]
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT class_id, branch, section
            FROM classes
            WHERE class_id = %s;
            """,
            (class_id,),
        )
        class_row = cursor.fetchone()
        if class_row is None:
            raise HTTPException(status_code=404, detail="Class not found")

        subject_id_filter: str | None = None
        lab_batch_filter: str | None = None
        if assignment_id is not None:
            cursor.execute(
                """
                SELECT faculty_id, class_id, subject_id, lab_batch
                FROM teaching_assignment
                WHERE assignment_id = %s;
                """,
                (assignment_id,),
            )
            assignment_row = cursor.fetchone()
            if assignment_row is None:
                raise HTTPException(status_code=404, detail="Assignment not found")
            if assignment_row[0] != faculty_id:
                raise HTTPException(
                    status_code=403, detail="not allowed to perform this action"
                )
            if assignment_row[1] != class_id:
                raise HTTPException(
                    status_code=404, detail="Assignment not found for this class"
                )
            subject_id_filter = assignment_row[2]
            lab_batch_filter = assignment_row[3]
        else:
            cursor.execute(
                """
                SELECT 1
                FROM teaching_assignment
                WHERE class_id = %s
                  AND faculty_id = %s
                LIMIT 1;
                """,
                (class_id, faculty_id),
            )
            if cursor.fetchone() is None:
                raise HTTPException(
                    status_code=403, detail="not allowed to perform this action"
                )

        cursor.execute(
            """
            SELECT
                st.enrollment_no,
                st.student_name,
                st.roll_no,
                st.class_id,
                st.lab_batch,
                COALESCE(pk.has_passkey, FALSE) AS biometric_enrolled,
                pk.device_label,
                COALESCE(att.attended, 0) AS attended,
                COALESCE(att.missed, 0) AS missed
            FROM students st
            LEFT JOIN LATERAL (
                SELECT sp.device_label, TRUE AS has_passkey
                FROM student_passkeys sp
                WHERE sp.enrollment_no = st.enrollment_no
                ORDER BY sp.created_at DESC, sp.passkey_id DESC
                LIMIT 1
            ) pk ON TRUE
            LEFT JOIN (
                SELECT
                    a.enrollment_no,
                    COUNT(*) FILTER (WHERE a.status = 'PRESENT') AS attended,
                    COUNT(*) FILTER (WHERE a.status = 'ABSENT') AS missed
                FROM attendance a
                JOIN attendance_session s ON s.session_id = a.session_id
                JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
                WHERE ta.faculty_id = %s
                  AND ta.class_id = %s
                  AND (
                      %s::varchar IS NULL
                      OR (
                          ta.subject_id = %s
                          AND ta.lab_batch IS NOT DISTINCT FROM %s::varchar
                      )
                  )
                GROUP BY a.enrollment_no
            ) att ON att.enrollment_no = st.enrollment_no
            WHERE st.class_id = %s
              AND (%s::varchar IS NULL OR st.lab_batch = %s)
            ORDER BY st.roll_no ASC;
            """,
            (
                faculty_id,
                class_id,
                subject_id_filter,
                subject_id_filter,
                lab_batch_filter,
                class_id,
                lab_batch_filter,
                lab_batch_filter,
            ),
        )
        rows = cursor.fetchall()
        students = []
        for row in rows:
            attended = int(row[7])
            missed = int(row[8])
            total = attended + missed
            students.append(
                {
                    "enrollment_no": row[0],
                    "student_name": row[1],
                    "roll_no": int(row[2]),
                    "class_id": int(row[3]),
                    "lab_batch": row[4],
                    "biometric_enrolled": bool(row[5]),
                    "device_label": row[6],
                    "attended": attended,
                    "missed": missed,
                    "total": total,
                    "attendance_pct": round((attended / total) * 100)
                    if total > 0
                    else 0,
                }
            )

        return {
            "class_info": {
                "class_id": int(class_row[0]),
                "branch": class_row[1],
                "section": class_row[2],
            },
            "students": students,
        }
    finally:
        cursor.close()


@app.get("/faculty/students/{enrollment_no}/attendance")
def get_faculty_student_attendance(
    enrollment_no: str,
    payload: dict[str, Any] = Depends(require_faculty),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Return day-wise and subject-wise attendance detail for a student in the faculty's classes."""
    _ensure_runtime_tables(db)
    clean_enrollment = enrollment_no.strip()
    if not clean_enrollment:
        raise HTTPException(status_code=404, detail="Student not found")

    faculty_id = payload["faculty_id"]
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT
                st.enrollment_no,
                st.student_name,
                st.roll_no,
                st.class_id,
                c.branch,
                c.section,
                st.lab_batch
            FROM students st
            JOIN classes c ON c.class_id = st.class_id
            WHERE LOWER(st.enrollment_no) = LOWER(%s);
            """,
            (clean_enrollment,),
        )
        student_row = cursor.fetchone()
        if student_row is None:
            raise HTTPException(status_code=404, detail="Student not found")

        canonical_enrollment = student_row[0]
        student_class_id = int(student_row[3])
        student_lab_batch = student_row[6]

        cursor.execute(
            """
            SELECT 1
            FROM teaching_assignment ta
            JOIN students st
              ON st.class_id = ta.class_id
             AND (ta.lab_batch IS NULL OR st.lab_batch = ta.lab_batch)
            WHERE ta.faculty_id = %s
              AND st.enrollment_no = %s
            LIMIT 1;
            """,
            (faculty_id, canonical_enrollment),
        )
        if cursor.fetchone() is None:
            raise HTTPException(
                status_code=403, detail="not allowed to perform this action"
            )

        cursor.execute(
            """
            SELECT passkey_id, device_label, rp_id, created_at
            FROM student_passkeys
            WHERE enrollment_no = %s
            ORDER BY created_at DESC, passkey_id DESC;
            """,
            (canonical_enrollment,),
        )
        passkeys = [
            {
                "passkey_id": int(pk_row[0]),
                "device_label": pk_row[1],
                "rp_id": pk_row[2],
                "created_at": pk_row[3].isoformat() if pk_row[3] is not None else None,
            }
            for pk_row in cursor.fetchall()
        ]

        cursor.execute(
            """
            SELECT
                sub.subject_id,
                sub.subject_name,
                COUNT(a.attendance_id) FILTER (WHERE a.status = 'PRESENT') AS attended,
                COUNT(a.attendance_id) FILTER (WHERE a.status = 'ABSENT') AS missed
            FROM teaching_assignment ta
            JOIN subjects sub ON sub.subject_id = ta.subject_id
            LEFT JOIN attendance_session s ON s.assignment_id = ta.assignment_id
            LEFT JOIN attendance a
                ON a.session_id = s.session_id
               AND a.enrollment_no = %s
            WHERE ta.faculty_id = %s
              AND ta.class_id = %s
              AND (ta.lab_batch IS NULL OR %s::varchar = ta.lab_batch)
            GROUP BY sub.subject_id, sub.subject_name
            ORDER BY sub.subject_id ASC;
            """,
            (
                canonical_enrollment,
                faculty_id,
                student_class_id,
                student_lab_batch,
            ),
        )
        subject_breakdown = []
        total_attended = 0
        total_missed = 0
        for row in cursor.fetchall():
            attended = int(row[2])
            missed = int(row[3])
            total = attended + missed
            total_attended += attended
            total_missed += missed
            subject_breakdown.append(
                {
                    "subject_id": row[0],
                    "subject_name": row[1],
                    "attended": attended,
                    "missed": missed,
                    "total": total,
                    "percentage": round((attended / total) * 100)
                    if total > 0
                    else 0,
                }
            )

        total_records = total_attended + total_missed
        summary = {
            "attended": total_attended,
            "missed": total_missed,
            "total": total_records,
            "percentage": round((total_attended / total_records) * 100)
            if total_records > 0
            else 0,
        }

        cursor.execute(
            """
            SELECT
                a.attendance_id,
                s.session_id,
                s.session_token,
                s.assignment_id,
                ta.subject_id,
                sub.subject_name,
                ta.room_no,
                ta.lab_batch,
                s.session_date,
                s.started_at,
                s.closed_at,
                s.status AS session_status,
                COALESCE(a.status, 'PENDING') AS status,
                a.marked_at,
                COALESCE(a.ble_verified, FALSE) AS ble_verified,
                a.ble_device_name
            FROM attendance_session s
            JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
            JOIN subjects sub ON sub.subject_id = ta.subject_id
            LEFT JOIN attendance a
                ON a.session_id = s.session_id
               AND a.enrollment_no = %s
            WHERE ta.faculty_id = %s
              AND ta.class_id = %s
              AND (ta.lab_batch IS NULL OR %s::varchar = ta.lab_batch)
            ORDER BY s.session_date DESC, s.started_at DESC, s.session_id DESC
            LIMIT 200;
            """,
            (
                canonical_enrollment,
                faculty_id,
                student_class_id,
                student_lab_batch,
            ),
        )
        day_wise = [
            {
                "attendance_id": int(row[0]) if row[0] is not None else None,
                "session_id": int(row[1]),
                "session_token": row[2],
                "assignment_id": int(row[3]),
                "subject_id": row[4],
                "subject_name": row[5],
                "room_no": row[6],
                "lab_batch": row[7],
                "session_date": str(row[8]),
                "started_at": _format_hhmm(row[9]),
                "closed_at": _format_hhmm(row[10]),
                "session_status": row[11],
                "status": row[12],
                "marked_at": _format_ampm(row[13]),
                "ble_verified": bool(row[14]),
                "ble_device_name": row[15],
            }
            for row in cursor.fetchall()
        ]

        return {
            "student": {
                "enrollment_no": canonical_enrollment,
                "student_name": student_row[1],
                "roll_no": int(student_row[2]),
                "class_id": student_class_id,
                "branch": student_row[4],
                "section": student_row[5],
                "lab_batch": student_lab_batch,
                "biometric_enrolled": len(passkeys) > 0,
                "passkeys": passkeys,
            },
            "summary": summary,
            "subject_breakdown": subject_breakdown,
            "day_wise": day_wise,
        }
    finally:
        cursor.close()


def _build_qr_image(token: str) -> Any:
    qr = qrcode.QRCode()
    qr.add_data(token)
    qr.make()
    return qr.make_image()


@app.post("/attendance/session/start")
def start_session(
    assignment_id: int,
    body: StartSessionRequest | None = None,
    payload: dict[str, Any] = Depends(jwt_auth),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    _ensure_runtime_tables(db)
    ble_required = bool(body.ble_required) if body is not None else False
    ble_strict = bool(body.ble_strict) if body is not None else False
    ble_beacon_name = (
        ((body.ble_beacon_name or "").strip()[:100] or None)
        if body is not None
        else None
    )
    ble_service_uuid = (
        ((body.ble_service_uuid or "").strip()[:64] or None)
        if body is not None
        else None
    )

    cursor = db.cursor()
    try:
        cursor.execute(
            "SELECT faculty_id FROM teaching_assignment WHERE assignment_id = %s FOR UPDATE;",
            (assignment_id,),
        )
        faculty_row = cursor.fetchone()
        if faculty_row is None:
            raise HTTPException(status_code=404, detail="Assignment not found")

        if (
            payload.get("role") != "faculty"
            or payload.get("faculty_id") != faculty_row[0]
        ):
            raise HTTPException(
                status_code=403, detail="not allowed to perform this action"
            )

        cursor.execute(
            """
            SELECT 1
            FROM attendance_session
            WHERE assignment_id = %s AND status = 'OPEN'
            LIMIT 1;
            """,
            (assignment_id,),
        )
        if cursor.fetchone() is not None:
            raise HTTPException(
                status_code=409,
                detail="An OPEN session already exists for this assignment",
            )

        current = _now_in_app_tz()
        token = secrets.token_urlsafe(10)
        session_date = current.date()
        started_at = current.time()
        status = "OPEN"

        cursor.execute(
            """
            INSERT INTO attendance_session
                (
                    assignment_id,
                    session_token,
                    session_date,
                    started_at,
                    status,
                    ble_required,
                    ble_strict,
                    ble_beacon_name,
                    ble_service_uuid
                )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING session_id;
            """,
            (
                assignment_id,
                token,
                session_date,
                started_at,
                status,
                ble_required,
                ble_strict,
                ble_beacon_name,
                ble_service_uuid,
            ),
        )
        inserted = cursor.fetchone()
        db.commit()
        session_id = int(inserted[0])  # type: ignore[index]

        img = _build_qr_image(token)
        img.save(QR_DIR / f"qr_{token}.png")  # type: ignore[arg-type]

        return {
            "message": "session created",
            "session_key": token,
            "session_id": session_id,
            "assignment_id": assignment_id,
            "session_date": str(session_date),
            "started_at": started_at.strftime("%H:%M:%S"),
            "status": status,
            "ble_required": ble_required,
            "ble_strict": ble_strict,
            "ble_beacon_name": ble_beacon_name,
            "ble_service_uuid": ble_service_uuid,
        }
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.get("/attendance/session/qr/{token}")
def get_session_qr(
    token: str,
    payload: dict[str, Any] = Depends(jwt_auth),
    db: psycopg.Connection = Depends(get_db),
) -> Response:
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT s.session_id, ta.faculty_id, s.status
            FROM attendance_session s
            JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
            WHERE s.session_token = %s;
            """,
            (token,),
        )
        row = cursor.fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="session not found")

        if payload.get("role") != "faculty" or payload.get("faculty_id") != row[1]:
            raise HTTPException(
                status_code=403, detail="not allowed to perform this action"
            )

        path = QR_DIR / f"qr_{token}.png"
        if path.exists():
            return FileResponse(path, media_type="image/png")

        if row[2] != "OPEN":
            raise HTTPException(status_code=404, detail="QR code not found")

        img = _build_qr_image(token)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        return Response(content=buf.getvalue(), media_type="image/png")
    finally:
        cursor.close()


@app.post("/attendance/session/close")
def close_session(
    token: str,
    payload: dict[str, Any] = Depends(jwt_auth),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, str]:
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT s.session_id, s.assignment_id, s.status,
                   ta.faculty_id, ta.class_id, ta.lab_batch
            FROM attendance_session s
            JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
            WHERE s.session_token = %s
            FOR UPDATE OF s;
            """,
            (token,),
        )
        row = cursor.fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Session not found")

        session_id, _, status, faculty_id, class_id, lab_batch = row
        if status == "CLOSED":
            raise HTTPException(status_code=409, detail="Session is already closed")

        if payload.get("role") != "faculty" or payload.get("faculty_id") != faculty_id:
            raise HTTPException(
                status_code=403, detail="not allowed to perform this action"
            )

        closed_at = _now_in_app_tz().time()
        cursor.execute(
            """
            INSERT INTO attendance (session_id, enrollment_no, status, marked_at)
            SELECT %s, st.enrollment_no, 'ABSENT', %s
            FROM students st
            WHERE st.class_id = %s
              AND (%s::varchar IS NULL OR st.lab_batch = %s)
              AND NOT EXISTS (
                  SELECT 1
                  FROM attendance a
                  WHERE a.session_id = %s
                    AND a.enrollment_no = st.enrollment_no
              );
            """,
            (session_id, closed_at, class_id, lab_batch, lab_batch, session_id),
        )
        cursor.execute(
            """
            UPDATE attendance_session
            SET status = 'CLOSED', closed_at = %s
            WHERE session_token = %s;
            """,
            (closed_at, token),
        )
        db.commit()

        qr_path = QR_DIR / f"qr_{token}.png"
        if qr_path.exists():
            qr_path.unlink()

        return {
            "message": "Session closed successfully",
            "closed_at": closed_at.strftime("%H:%M:%S"),
        }
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.get("/attendance/sessions")
def list_attendance_sessions(
    status: str | None = None,
    payload: dict[str, Any] = Depends(require_faculty),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, list[dict[str, Any]]]:
    _ensure_runtime_tables(db)
    status_filter = status.strip().upper() if status and status.strip() else None
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT
                s.session_id,
                s.assignment_id,
                s.session_token,
                s.session_date,
                s.started_at,
                s.closed_at,
                s.status,
                ta.subject_id,
                sub.subject_name,
                c.branch,
                c.section,
                ta.lab_batch,
                ta.room_no,
                COALESCE(att_counts.present_count, 0) AS present,
                COALESCE(att_counts.absent_count, 0) AS absent,
                (
                    SELECT COUNT(*)
                    FROM students st
                    WHERE st.class_id = ta.class_id
                      AND (ta.lab_batch IS NULL OR st.lab_batch = ta.lab_batch)
                ) AS total_eligible,
                s.ble_required,
                s.ble_strict,
                s.ble_beacon_name,
                s.ble_service_uuid
            FROM attendance_session s
            JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
            JOIN subjects sub ON sub.subject_id = ta.subject_id
            JOIN classes c ON c.class_id = ta.class_id
            LEFT JOIN (
                SELECT
                    session_id,
                    COUNT(*) FILTER (WHERE status = 'PRESENT') AS present_count,
                    COUNT(*) FILTER (WHERE status = 'ABSENT') AS absent_count
                FROM attendance
                GROUP BY session_id
            ) att_counts ON att_counts.session_id = s.session_id
            WHERE ta.faculty_id = %s
              AND (%s::varchar IS NULL OR s.status = %s)
            ORDER BY s.session_date DESC, s.started_at DESC
            LIMIT 100;
            """,
            (payload["faculty_id"], status_filter, status_filter),
        )
        rows = cursor.fetchall()
        return {"sessions": [_build_session_dict(row) for row in rows]}
    finally:
        cursor.close()


@app.get("/attendance/session/{token}/roster")
def get_session_roster(
    token: str,
    payload: dict[str, Any] = Depends(require_faculty),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    _ensure_runtime_tables(db)
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT
                s.session_id,
                s.assignment_id,
                s.session_token,
                s.session_date,
                s.started_at,
                s.closed_at,
                s.status,
                ta.subject_id,
                sub.subject_name,
                c.branch,
                c.section,
                ta.lab_batch,
                ta.room_no,
                COALESCE(att_counts.present_count, 0) AS present,
                COALESCE(att_counts.absent_count, 0) AS absent,
                (
                    SELECT COUNT(*)
                    FROM students st
                    WHERE st.class_id = ta.class_id
                      AND (ta.lab_batch IS NULL OR st.lab_batch = ta.lab_batch)
                ) AS total_eligible,
                s.ble_required,
                s.ble_strict,
                s.ble_beacon_name,
                s.ble_service_uuid,
                ta.faculty_id,
                ta.class_id
            FROM attendance_session s
            JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
            JOIN subjects sub ON sub.subject_id = ta.subject_id
            JOIN classes c ON c.class_id = ta.class_id
            LEFT JOIN (
                SELECT
                    session_id,
                    COUNT(*) FILTER (WHERE status = 'PRESENT') AS present_count,
                    COUNT(*) FILTER (WHERE status = 'ABSENT') AS absent_count
                FROM attendance
                GROUP BY session_id
            ) att_counts ON att_counts.session_id = s.session_id
            WHERE s.session_token = %s;
            """,
            (token,),
        )
        session_row = cursor.fetchone()
        if session_row is None:
            raise HTTPException(status_code=404, detail="Session not found")

        faculty_id = session_row[20]
        class_id = session_row[21]
        lab_batch = session_row[11]
        session_id = int(session_row[0])

        if faculty_id != payload["faculty_id"]:
            raise HTTPException(
                status_code=403, detail="not allowed to perform this action"
            )

        cursor.execute(
            """
            SELECT
                st.enrollment_no,
                st.student_name,
                st.roll_no,
                st.class_id,
                st.lab_batch,
                COALESCE(a.status, 'PENDING') AS status,
                a.marked_at,
                COALESCE(a.ble_verified, FALSE) AS ble_verified,
                a.ble_device_name,
                a.ble_rssi
            FROM students st
            LEFT JOIN attendance a
                ON a.session_id = %s
               AND a.enrollment_no = st.enrollment_no
            WHERE st.class_id = %s
              AND (%s::varchar IS NULL OR st.lab_batch = %s)
            ORDER BY st.roll_no ASC;
            """,
            (session_id, class_id, lab_batch, lab_batch),
        )
        student_rows = cursor.fetchall()
        students = [
            {
                "enrollment_no": row[0],
                "student_name": row[1],
                "roll_no": int(row[2]),
                "class_id": int(row[3]),
                "lab_batch": row[4],
                "status": row[5],
                "marked_at": _format_ampm(row[6]),
                "ble_verified": bool(row[7]),
                "ble_device_name": row[8],
                "ble_rssi": int(row[9]) if row[9] is not None else None,
            }
            for row in student_rows
        ]
        return {
            "session": _build_session_dict(session_row[:20]),
            "students": students,
        }
    finally:
        cursor.close()


@app.post("/attendance/session/{token}/override")
def override_session_attendance(
    token: str,
    request: OverrideAttendanceRequest,
    payload: dict[str, Any] = Depends(require_faculty),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Allow the session owner faculty to manually set a student's attendance status."""
    _ensure_runtime_tables(db)
    enrollment_no = request.enrollment_no.strip()
    if not enrollment_no:
        raise HTTPException(status_code=404, detail="Student not found")

    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT s.session_id, ta.faculty_id, ta.class_id, ta.lab_batch
            FROM attendance_session s
            JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
            WHERE s.session_token = %s
            FOR UPDATE OF s;
            """,
            (token,),
        )
        session_row = cursor.fetchone()
        if session_row is None:
            raise HTTPException(status_code=404, detail="Session not found")

        session_id, faculty_id, req_class_id, req_lab_batch = session_row
        if faculty_id != payload["faculty_id"]:
            raise HTTPException(
                status_code=403, detail="not allowed to perform this action"
            )

        cursor.execute(
            """
            SELECT enrollment_no, class_id, lab_batch
            FROM students
            WHERE LOWER(enrollment_no) = LOWER(%s);
            """,
            (enrollment_no,),
        )
        student_row = cursor.fetchone()
        if student_row is None:
            raise HTTPException(status_code=404, detail="Student not found")

        student_enrollment_no, student_class_id, student_lab_batch = student_row
        eligible = student_class_id == req_class_id and (
            req_lab_batch is None or student_lab_batch == req_lab_batch
        )
        if not eligible:
            raise HTTPException(
                status_code=403,
                detail="Student is not eligible for this session",
            )

        marked_time = _now_in_app_tz().time()
        if request.status == "ABSENT":
            cursor.execute(
                """
                INSERT INTO attendance (
                    session_id,
                    enrollment_no,
                    status,
                    marked_at,
                    ble_verified,
                    ble_device_name,
                    ble_rssi
                )
                VALUES (%s, %s, %s, %s, FALSE, NULL, NULL)
                ON CONFLICT (session_id, enrollment_no)
                DO UPDATE SET
                    status = EXCLUDED.status,
                    marked_at = EXCLUDED.marked_at,
                    ble_verified = FALSE,
                    ble_device_name = NULL,
                    ble_rssi = NULL;
                """,
                (session_id, student_enrollment_no, request.status, marked_time),
            )
        else:
            cursor.execute(
                """
                INSERT INTO attendance (session_id, enrollment_no, status, marked_at)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (session_id, enrollment_no)
                DO UPDATE SET status = EXCLUDED.status, marked_at = EXCLUDED.marked_at;
                """,
                (session_id, student_enrollment_no, request.status, marked_time),
            )
        db.commit()

        return {
            "message": "Attendance updated",
            "enrollment_no": student_enrollment_no,
            "status": request.status,
            "marked_at": _format_ampm(marked_time),
        }
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.post("/student/biometric/register/options")
def biometric_register_options(
    request: Request,
    payload: dict[str, Any] = Depends(require_student),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Generate WebAuthn registration options and store a 5-minute challenge."""
    enrollment_no = payload["enrollment_no"]
    _check_rate_limit("biometric_register_options", enrollment_no, 20, 60)
    _ensure_runtime_tables(db)
    origin, rp_id = _resolve_webauthn_context(request)
    cursor = db.cursor()
    try:
        cursor.execute(
            "SELECT student_name FROM students WHERE enrollment_no = %s;",
            (enrollment_no,),
        )
        student_row = cursor.fetchone()
        if student_row is None:
            raise HTTPException(status_code=404, detail="Student not found")
        student_name = student_row[0]

        cursor.execute(
            """
            SELECT 1
            FROM student_passkeys
            WHERE enrollment_no = %s AND rp_id = %s
            LIMIT 1;
            """,
            (enrollment_no, rp_id),
        )
        if cursor.fetchone() is not None:
            raise HTTPException(
                status_code=409,
                detail="A device fingerprint is already bound to this account. Ask your faculty to reset your device if needed.",
            )

        opts = webauthn.generate_registration_options(
            rp_id=rp_id,
            rp_name="Smart Presence",
            user_id=enrollment_no.encode("utf-8"),
            user_name=enrollment_no,
            user_display_name=student_name,
            authenticator_selection=AuthenticatorSelectionCriteria(
                authenticator_attachment=AuthenticatorAttachment.PLATFORM,
                user_verification=UserVerificationRequirement.REQUIRED,
            ),
            exclude_credentials=[],
        )
        _prune_stale_challenges(cursor)
        expires_at = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(
            minutes=5
        )
        cursor.execute(
            """
            INSERT INTO webauthn_challenges (
                enrollment_no, purpose, challenge, rp_id, origin, expires_at
            )
            VALUES (%s, %s, %s, %s, %s, %s)
            RETURNING challenge_id;
            """,
            (enrollment_no, "register", opts.challenge, rp_id, origin, expires_at),
        )
        challenge_row = cursor.fetchone()
        assert challenge_row is not None
        challenge_id = int(challenge_row[0])
        db.commit()
        return {
            "challenge_id": challenge_id,
            "options": json.loads(options_to_json(opts)),
        }
    except HTTPException:
        db.rollback()
        raise
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.post("/student/biometric/register/verify")
def biometric_register_verify(
    body: BiometricRegisterVerifyRequest,
    request: Request,
    payload: dict[str, Any] = Depends(require_student),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Verify a WebAuthn registration attestation and persist the student's passkey."""
    _ensure_runtime_tables(db)
    origin, rp_id = _resolve_webauthn_context(request)
    enrollment_no = payload["enrollment_no"]
    clean_label = body.device_label.strip() if body.device_label else None
    if clean_label == "":
        clean_label = None

    cursor = db.cursor()
    try:
        expected_challenge = _fetch_valid_challenge(
            cursor,
            challenge_id=body.challenge_id,
            enrollment_no=enrollment_no,
            purpose="register",
            rp_id=rp_id,
            origin=origin,
            error_status=400,
            error_detail="Invalid or expired biometric registration challenge",
        )
        cursor.execute(
            "SELECT 1 FROM students WHERE enrollment_no = %s FOR UPDATE;",
            (enrollment_no,),
        )
        if cursor.fetchone() is None:
            raise HTTPException(status_code=404, detail="Student not found")

        cursor.execute(
            """
            SELECT 1
            FROM student_passkeys
            WHERE enrollment_no = %s AND rp_id = %s
            LIMIT 1;
            """,
            (enrollment_no, rp_id),
        )
        if cursor.fetchone() is not None:
            db.rollback()
            raise HTTPException(
                status_code=409,
                detail="A device fingerprint is already bound to this account. Ask your faculty to reset your device if needed.",
            )

        try:
            verified = webauthn.verify_registration_response(
                credential=body.credential,
                expected_challenge=expected_challenge,
                expected_rp_id=rp_id,
                expected_origin=origin,
                require_user_verification=True,
            )
        except (InvalidRegistrationResponse, WebAuthnException) as exc:
            db.rollback()
            raise HTTPException(
                status_code=400,
                detail=f"Biometric registration verification failed: {exc}",
            )

        cursor.execute(
            "UPDATE webauthn_challenges SET used = TRUE WHERE challenge_id = %s;",
            (body.challenge_id,),
        )
        credential_id_b64 = bytes_to_base64url(verified.credential_id)
        cursor.execute(
            """
            INSERT INTO student_passkeys (
                enrollment_no, credential_id, public_key, sign_count, rp_id, device_label
            )
            VALUES (%s, %s, %s, %s, %s, %s)
            RETURNING passkey_id;
            """,
            (
                enrollment_no,
                credential_id_b64,
                bytes(verified.credential_public_key),
                int(verified.sign_count),
                rp_id,
                clean_label,
            ),
        )
        passkey_row = cursor.fetchone()
        assert passkey_row is not None
        passkey_id = int(passkey_row[0])
        db.commit()
        return {
            "message": "Biometric fingerprint enrolled",
            "passkey_id": passkey_id,
            "device_label": clean_label,
        }
    except UniqueViolation as exc:
        db.rollback()
        if (
            getattr(exc.diag, "constraint_name", None)
            == "student_passkeys_one_per_student_rp_idx"
        ):
            raise HTTPException(
                status_code=409,
                detail="A device fingerprint is already bound to this account. Ask your faculty to reset your device if needed.",
            )
        raise HTTPException(
            status_code=409,
            detail="This biometric passkey is already enrolled",
        )
    except HTTPException:
        db.rollback()
        raise
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.delete("/student/biometric/passkeys/{passkey_id}")
def delete_student_passkey(
    passkey_id: int,
    payload: dict[str, Any] = Depends(require_student),
) -> dict[str, Any]:
    """Reject student self-deletion of bound biometric passkeys."""
    raise HTTPException(
        status_code=403,
        detail="Students cannot remove their bound device fingerprint. Contact faculty to reset your device.",
    )


@app.post("/faculty/students/{enrollment_no}/biometric/reset")
def faculty_reset_student_biometric(
    enrollment_no: str,
    payload: dict[str, Any] = Depends(require_faculty),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Allow assigned faculty to reset a student's bound biometric passkey and challenges."""
    faculty_id = payload["faculty_id"]
    _check_rate_limit("faculty_biometric_reset", str(faculty_id), 30, 60)
    _ensure_runtime_tables(db)
    clean_enrollment = enrollment_no.strip()
    if not clean_enrollment:
        raise HTTPException(status_code=404, detail="Student not found")

    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT enrollment_no
            FROM students
            WHERE LOWER(enrollment_no) = LOWER(%s)
            FOR UPDATE;
            """,
            (clean_enrollment,),
        )
        student_row = cursor.fetchone()
        if student_row is None:
            raise HTTPException(status_code=404, detail="Student not found")
        canonical_enrollment_no = student_row[0]

        cursor.execute(
            """
            SELECT 1
            FROM teaching_assignment ta
            JOIN students st
              ON st.class_id = ta.class_id
             AND (ta.lab_batch IS NULL OR st.lab_batch = ta.lab_batch)
            WHERE ta.faculty_id = %s
              AND st.enrollment_no = %s
            LIMIT 1;
            """,
            (faculty_id, canonical_enrollment_no),
        )
        if cursor.fetchone() is None:
            raise HTTPException(
                status_code=403,
                detail="You can only reset device fingerprints for students in your assigned classes.",
            )

        cursor.execute(
            "DELETE FROM student_passkeys WHERE enrollment_no = %s;",
            (canonical_enrollment_no,),
        )
        deleted_count = int(cursor.rowcount or 0)
        cursor.execute(
            "DELETE FROM webauthn_challenges WHERE enrollment_no = %s;",
            (canonical_enrollment_no,),
        )
        db.commit()
        return {
            "message": "Device fingerprint reset successfully",
            "enrollment_no": canonical_enrollment_no,
            "removed_count": deleted_count,
        }
    except HTTPException:
        db.rollback()
        raise
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.post("/student/biometric/assert/options")
def biometric_assert_options(
    request: Request,
    payload: dict[str, Any] = Depends(require_student),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Generate WebAuthn assertion options for attendance verification."""
    enrollment_no = payload["enrollment_no"]
    _check_rate_limit("biometric_assert_options", enrollment_no, 20, 60)
    _ensure_runtime_tables(db)
    origin, rp_id = _resolve_webauthn_context(request)
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT credential_id
            FROM student_passkeys
            WHERE enrollment_no = %s AND rp_id = %s
            ORDER BY created_at ASC;
            """,
            (enrollment_no, rp_id),
        )
        rows = cursor.fetchall()
        if not rows:
            raise HTTPException(
                status_code=400,
                detail="No fingerprint enrolled for this site yet. Enroll your fingerprint first.",
            )

        allow_credentials = [
            PublicKeyCredentialDescriptor(id=base64url_to_bytes(row[0])) for row in rows
        ]
        opts = webauthn.generate_authentication_options(
            rp_id=rp_id,
            allow_credentials=allow_credentials,
            user_verification=UserVerificationRequirement.REQUIRED,
        )
        _prune_stale_challenges(cursor)
        expires_at = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(
            minutes=5
        )
        cursor.execute(
            """
            INSERT INTO webauthn_challenges (
                enrollment_no, purpose, challenge, rp_id, origin, expires_at
            )
            VALUES (%s, %s, %s, %s, %s, %s)
            RETURNING challenge_id;
            """,
            (enrollment_no, "mark", opts.challenge, rp_id, origin, expires_at),
        )
        challenge_row = cursor.fetchone()
        assert challenge_row is not None
        challenge_id = int(challenge_row[0])
        db.commit()
        return {
            "challenge_id": challenge_id,
            "options": json.loads(options_to_json(opts)),
        }
    except HTTPException:
        db.rollback()
        raise
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.get("/student/session/requirements")
def get_student_session_requirements(
    token: str,
    payload: dict[str, Any] = Depends(require_student),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    """Return BLE proximity requirements and eligibility state for a scanned session."""
    _ensure_runtime_tables(db)
    enrollment_no = payload["enrollment_no"]
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT
                s.session_id,
                s.status,
                ta.class_id,
                ta.lab_batch,
                ta.room_no,
                sub.subject_id,
                sub.subject_name,
                s.ble_required,
                s.ble_strict,
                s.ble_beacon_name,
                s.ble_service_uuid
            FROM attendance_session s
            JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
            JOIN subjects sub ON sub.subject_id = ta.subject_id
            WHERE s.session_token = %s;
            """,
            (token,),
        )
        session_row = cursor.fetchone()
        if session_row is None:
            raise HTTPException(
                status_code=404, detail="Invalid or expired session token"
            )

        (
            session_id,
            status,
            req_class_id,
            req_lab_batch,
            room_no,
            subject_id,
            subject_name,
            ble_required,
            ble_strict,
            ble_beacon_name,
            ble_service_uuid,
        ) = session_row

        if status == "CLOSED":
            raise HTTPException(status_code=403, detail="Session is CLOSED")
        if status != "OPEN":
            raise HTTPException(
                status_code=403, detail="not allowed to perform this action"
            )

        cursor.execute(
            "SELECT class_id, lab_batch FROM students WHERE enrollment_no = %s;",
            (enrollment_no,),
        )
        student_row = cursor.fetchone()
        if student_row is None:
            raise HTTPException(status_code=404, detail="Student not found")

        student_class_id, student_lab_batch = student_row
        eligible = student_class_id == req_class_id and (
            req_lab_batch is None or student_lab_batch == req_lab_batch
        )
        if not eligible:
            raise HTTPException(
                status_code=403,
                detail="Class / Lab Batch mismatch — you are not eligible for this session",
            )

        cursor.execute(
            """
            SELECT 1
            FROM attendance
            WHERE session_id = %s
              AND enrollment_no = %s
            LIMIT 1;
            """,
            (session_id, enrollment_no),
        )
        already_marked = cursor.fetchone() is not None

        return {
            "session_id": int(session_id),
            "subject_id": subject_id,
            "subject_name": subject_name,
            "room_no": room_no,
            "lab_batch": req_lab_batch,
            "ble_required": bool(ble_required),
            "ble_strict": bool(ble_strict),
            "ble_beacon_name": ble_beacon_name,
            "ble_service_uuid": ble_service_uuid,
            "already_marked": already_marked,
        }
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.post("/student/attendance/mark")
def attendance_mark(
    token: str,
    request: Request,
    body: BiometricMarkRequest | None = None,
    payload: dict[str, Any] = Depends(require_student),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    enrollment_no = payload["enrollment_no"]
    _check_rate_limit("attendance_mark", enrollment_no, 30, 60)
    _ensure_runtime_tables(db)
    require_biometric = (
        os.getenv("REQUIRE_BIOMETRIC_ATTENDANCE", "true").strip().lower() != "false"
    )

    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT
                s.session_id,
                s.status,
                ta.class_id,
                ta.lab_batch,
                sub.subject_id,
                sub.subject_name,
                s.ble_required,
                s.ble_strict,
                s.ble_beacon_name,
                s.ble_service_uuid
            FROM attendance_session s
            JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
            JOIN subjects sub ON sub.subject_id = ta.subject_id
            WHERE s.session_token = %s
            FOR UPDATE OF s;
            """,
            (token,),
        )
        session_row = cursor.fetchone()
        if session_row is None:
            raise HTTPException(
                status_code=404, detail="Invalid or expired session token"
            )

        (
            session_id,
            status,
            req_class_id,
            req_lab_batch,
            subject_id,
            subject_name,
            ble_required,
            ble_strict,
            ble_beacon_name,
            ble_service_uuid,
        ) = session_row
        if status == "CLOSED":
            raise HTTPException(status_code=403, detail="Session is CLOSED")
        if status != "OPEN":
            raise HTTPException(
                status_code=403, detail="not allowed to perform this action"
            )

        cursor.execute(
            "SELECT class_id, lab_batch FROM students WHERE enrollment_no = %s;",
            (enrollment_no,),
        )
        student_row = cursor.fetchone()
        if student_row is None:
            raise HTTPException(status_code=404, detail="Student not found")

        student_class_id, student_lab_batch = student_row
        eligible = student_class_id == req_class_id and (
            req_lab_batch is None or student_lab_batch == req_lab_batch
        )
        if not eligible:
            raise HTTPException(
                status_code=403,
                detail="Class / Lab Batch mismatch — you are not eligible for this session",
            )

        ble_verified, ble_device_name, ble_rssi = _validate_ble_proximity(
            ble_required=bool(ble_required),
            ble_strict=bool(ble_strict),
            ble_beacon_name=ble_beacon_name,
            ble_service_uuid=ble_service_uuid,
            ble_proof=body.ble_proof if body is not None else None,
        )

        if require_biometric:
            if (
                body is None
                or body.challenge_id is None
                or not isinstance(body.credential, dict)
            ):
                raise HTTPException(
                    status_code=403,
                    detail="Biometric fingerprint verification is required before marking attendance.",
                )
            origin, rp_id = _resolve_webauthn_context(request)
            expected_challenge = _fetch_valid_challenge(
                cursor,
                challenge_id=body.challenge_id,
                enrollment_no=enrollment_no,
                purpose="mark",
                rp_id=rp_id,
                origin=origin,
                error_status=403,
                error_detail="Fingerprint verification failed. Please try again.",
            )
            credential_id = body.credential.get("id")
            if not isinstance(credential_id, str) or not credential_id:
                raise HTTPException(
                    status_code=403,
                    detail="Fingerprint verification failed. Please try again.",
                )
            cursor.execute(
                """
                SELECT passkey_id, public_key, sign_count
                FROM student_passkeys
                WHERE enrollment_no = %s
                  AND credential_id = %s
                  AND rp_id = %s
                FOR UPDATE;
                """,
                (enrollment_no, credential_id, rp_id),
            )
            passkey_row = cursor.fetchone()
            if passkey_row is None:
                raise HTTPException(
                    status_code=403,
                    detail="Fingerprint verification failed. Please try again.",
                )
            passkey_id, public_key, sign_count = passkey_row
            try:
                verified = webauthn.verify_authentication_response(
                    credential=body.credential,
                    expected_challenge=expected_challenge,
                    expected_rp_id=rp_id,
                    expected_origin=origin,
                    credential_public_key=bytes(public_key),
                    credential_current_sign_count=int(sign_count),
                    require_user_verification=True,
                )
            except (InvalidAuthenticationResponse, WebAuthnException):
                db.rollback()
                raise HTTPException(
                    status_code=403,
                    detail="Fingerprint verification failed. Please try again.",
                )

            cursor.execute(
                "UPDATE webauthn_challenges SET used = TRUE WHERE challenge_id = %s;",
                (body.challenge_id,),
            )
            cursor.execute(
                "UPDATE student_passkeys SET sign_count = %s WHERE passkey_id = %s;",
                (int(verified.new_sign_count), passkey_id),
            )

        marked_time = _now_in_app_tz().time()
        cursor.execute(
            """
            INSERT INTO attendance (
                session_id,
                enrollment_no,
                status,
                marked_at,
                ble_verified,
                ble_device_name,
                ble_rssi
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s);
            """,
            (
                session_id,
                enrollment_no,
                "PRESENT",
                marked_time,
                ble_verified,
                ble_device_name,
                ble_rssi,
            ),
        )
        db.commit()

        return {
            "message": "Attendance marked",
            "subject": f"{subject_id} · {subject_name}",
            "marked_at": _format_ampm(marked_time),
            "ble_verified": ble_verified,
        }
    except UniqueViolation:
        db.rollback()
        raise HTTPException(
            status_code=409, detail="Attendance already marked for this session"
        )
    except HTTPException:
        db.rollback()
        raise
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.get("/student/me")
def get_student_me(
    payload: dict[str, Any] = Depends(require_student),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT
                st.enrollment_no,
                st.student_name,
                st.roll_no,
                st.class_id,
                c.branch,
                c.section,
                st.lab_batch
            FROM students st
            JOIN classes c ON c.class_id = st.class_id
            WHERE st.enrollment_no = %s;
            """,
            (payload["enrollment_no"],),
        )
        row = cursor.fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Student not found")
        return {
            "enrollment_no": row[0],
            "student_name": row[1],
            "roll_no": int(row[2]),
            "class_id": int(row[3]),
            "branch": row[4],
            "section": row[5],
            "lab_batch": row[6],
        }
    finally:
        cursor.close()


@app.get("/student/dashboard")
def get_student_dashboard(
    request: Request,
    payload: dict[str, Any] = Depends(require_student),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    _ensure_runtime_tables(db)
    enrollment_no = payload["enrollment_no"]
    rp_id: str | None = None
    try:
        _, rp_id = _resolve_webauthn_context(request)
    except HTTPException:
        rp_id = None

    cursor = db.cursor()
    try:
        cursor.execute(
            """
            SELECT
                st.enrollment_no,
                st.student_name,
                st.roll_no,
                st.class_id,
                c.branch,
                c.section,
                st.lab_batch
            FROM students st
            JOIN classes c ON c.class_id = st.class_id
            WHERE st.enrollment_no = %s;
            """,
            (enrollment_no,),
        )
        profile_row = cursor.fetchone()
        if profile_row is None:
            raise HTTPException(status_code=404, detail="Student not found")

        if rp_id is not None:
            cursor.execute(
                """
                SELECT passkey_id, device_label, rp_id, created_at
                FROM student_passkeys
                WHERE enrollment_no = %s
                  AND rp_id = %s
                ORDER BY created_at DESC, passkey_id DESC;
                """,
                (enrollment_no, rp_id),
            )
        else:
            cursor.execute(
                """
                SELECT passkey_id, device_label, rp_id, created_at
                FROM student_passkeys
                WHERE enrollment_no = %s
                ORDER BY created_at DESC, passkey_id DESC;
                """,
                (enrollment_no,),
            )
        passkeys = [
            {
                "passkey_id": int(pk_row[0]),
                "device_label": pk_row[1],
                "rp_id": pk_row[2],
                "created_at": pk_row[3].isoformat() if pk_row[3] is not None else None,
            }
            for pk_row in cursor.fetchall()
        ]
        biometric_enrolled = len(passkeys) > 0

        profile = {
            "enrollment_no": profile_row[0],
            "student_name": profile_row[1],
            "roll_no": int(profile_row[2]),
            "class_id": int(profile_row[3]),
            "branch": profile_row[4],
            "section": profile_row[5],
            "lab_batch": profile_row[6],
            "biometric_enrolled": biometric_enrolled,
            "passkeys_count": len(passkeys),
            "passkeys": passkeys,
        }
        class_id = profile["class_id"]
        lab_batch = profile["lab_batch"]

        cursor.execute(
            """
            SELECT
                s.session_id,
                s.assignment_id,
                ta.subject_id,
                sub.subject_name,
                f.teacher_name,
                ta.room_no,
                ta.class_day,
                ta.start_time,
                ta.end_time,
                ta.lab_batch,
                s.session_date,
                s.started_at,
                a.status,
                s.ble_required,
                s.ble_strict,
                s.ble_beacon_name,
                s.ble_service_uuid
            FROM attendance_session s
            JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
            JOIN subjects sub ON sub.subject_id = ta.subject_id
            JOIN faculty f ON f.faculty_id = ta.faculty_id
            LEFT JOIN attendance a
                ON a.session_id = s.session_id
               AND a.enrollment_no = %s
            WHERE s.status = 'OPEN'
              AND ta.class_id = %s
              AND (ta.lab_batch IS NULL OR ta.lab_batch = %s)
            ORDER BY s.session_date DESC, s.started_at DESC;
            """,
            (enrollment_no, class_id, lab_batch),
        )
        active_sessions = [
            {
                "session_id": int(row[0]),
                "assignment_id": int(row[1]),
                "subject_id": row[2],
                "subject_name": row[3],
                "teacher_name": row[4],
                "room_no": row[5],
                "class_day": row[6],
                "start_time": _format_hhmm(row[7]),
                "end_time": _format_hhmm(row[8]),
                "lab_batch": row[9],
                "session_date": str(row[10]),
                "started_at": _format_hhmm(row[11]),
                "already_marked": row[12] is not None,
                "marked_status": row[12],
                "ble_required": bool(row[13]),
                "ble_strict": bool(row[14]),
                "ble_beacon_name": row[15],
                "ble_service_uuid": row[16],
            }
            for row in cursor.fetchall()
        ]

        cursor.execute(
            """
            SELECT
                ta.assignment_id,
                ta.subject_id,
                sub.subject_name,
                f.teacher_name,
                ta.room_no,
                ta.class_day,
                ta.start_time,
                ta.end_time,
                ta.lab_batch,
                COUNT(a.attendance_id) FILTER (WHERE a.status = 'PRESENT') AS attended,
                COUNT(a.attendance_id) FILTER (WHERE a.status = 'ABSENT') AS missed,
                (
                    SELECT a_latest.status
                    FROM attendance a_latest
                    JOIN attendance_session s_latest
                      ON s_latest.session_id = a_latest.session_id
                    WHERE a_latest.enrollment_no = %s
                      AND s_latest.assignment_id = ta.assignment_id
                    ORDER BY s_latest.session_date DESC, s_latest.started_at DESC, a_latest.attendance_id DESC
                    LIMIT 1
                ) AS latest_status
            FROM teaching_assignment ta
            JOIN subjects sub ON sub.subject_id = ta.subject_id
            JOIN faculty f ON f.faculty_id = ta.faculty_id
            LEFT JOIN attendance_session s ON s.assignment_id = ta.assignment_id
            LEFT JOIN attendance a
                ON a.session_id = s.session_id
               AND a.enrollment_no = %s
            WHERE ta.class_id = %s
              AND (ta.lab_batch IS NULL OR ta.lab_batch = %s)
            GROUP BY
                ta.assignment_id,
                ta.subject_id,
                sub.subject_name,
                f.teacher_name,
                ta.room_no,
                ta.class_day,
                ta.start_time,
                ta.end_time,
                ta.lab_batch
            ORDER BY ta.assignment_id ASC;
            """,
            (enrollment_no, enrollment_no, class_id, lab_batch),
        )
        subjects = []
        for row in cursor.fetchall():
            attended_count = int(row[9])
            missed_count = int(row[10])
            total_count = attended_count + missed_count
            subjects.append(
                {
                    "assignment_id": int(row[0]),
                    "subject_id": row[1],
                    "subject_name": row[2],
                    "teacher_name": row[3],
                    "room_no": row[4],
                    "class_day": row[5],
                    "start_time": _format_hhmm(row[6]),
                    "end_time": _format_hhmm(row[7]),
                    "lab_batch": row[8],
                    "attended": attended_count,
                    "missed": missed_count,
                    "total": total_count,
                    "percentage": round((attended_count / total_count) * 100)
                    if total_count > 0
                    else 0,
                    "status": row[11] or "PENDING",
                }
            )

        cursor.execute(
            """
            SELECT
                a.attendance_id,
                s.session_id,
                ta.subject_id,
                sub.subject_name,
                f.teacher_name,
                ta.room_no,
                ta.lab_batch,
                s.session_date,
                s.started_at,
                a.marked_at,
                a.status,
                COALESCE(a.ble_verified, FALSE)
            FROM attendance a
            JOIN attendance_session s ON s.session_id = a.session_id
            JOIN teaching_assignment ta ON ta.assignment_id = s.assignment_id
            JOIN subjects sub ON sub.subject_id = ta.subject_id
            JOIN faculty f ON f.faculty_id = ta.faculty_id
            WHERE a.enrollment_no = %s
            ORDER BY s.session_date DESC, s.started_at DESC, a.attendance_id DESC
            LIMIT 100;
            """,
            (enrollment_no,),
        )
        history = [
            {
                "attendance_id": int(row[0]),
                "session_id": int(row[1]),
                "subject_id": row[2],
                "subject_name": row[3],
                "teacher_name": row[4],
                "room_no": row[5],
                "lab_batch": row[6],
                "session_date": str(row[7]),
                "started_at": _format_hhmm(row[8]),
                "marked_at": _format_ampm(row[9]),
                "status": row[10],
                "ble_verified": bool(row[11]),
            }
            for row in cursor.fetchall()
        ]

        cursor.execute(
            """
            SELECT
                COUNT(*) FILTER (WHERE status = 'PRESENT') AS attended,
                COUNT(*) FILTER (WHERE status = 'ABSENT') AS missed
            FROM attendance
            WHERE enrollment_no = %s;
            """,
            (enrollment_no,),
        )
        overall_row = cursor.fetchone()
        total_attended = int(overall_row[0]) if overall_row else 0
        total_missed = int(overall_row[1]) if overall_row else 0
        total_records = total_attended + total_missed
        overall = {
            "attended": total_attended,
            "missed": total_missed,
            "total": total_records,
            "percentage": round((total_attended / total_records) * 100)
            if total_records > 0
            else 0,
        }

        return {
            "profile": profile,
            "biometric_enrolled": biometric_enrolled,
            "overall": overall,
            "active_sessions": active_sessions,
            "subjects": subjects,
            "history": history,
        }
    finally:
        cursor.close()
