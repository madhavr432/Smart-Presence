import datetime
import io
import os
from pathlib import Path
import secrets
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import bcrypt
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
import psycopg
from psycopg import Error
from psycopg.errors import UniqueViolation
from pydantic import BaseModel, Field
import qrcode

try:
    from database import get_db
except ImportError:
    from backend.database import get_db

ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
load_dotenv(ENV_PATH)

SECRET_KEY = os.getenv("SECRET_KEY")
ALGORITHM = os.getenv("ALGORITHM")
if SECRET_KEY is None or ALGORITHM is None:
    raise RuntimeError("SECRET_KEY or ALGORITHM not found in environment")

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

app = FastAPI(title="Smart Presence API")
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


class OverrideAttendanceRequest(BaseModel):
    """Request payload for manual faculty attendance override."""

    enrollment_no: Annotated[
        str, Field(..., min_length=1, description="Student enrollment number")
    ]
    status: Literal["PRESENT", "ABSENT"]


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


def jwt_auth(
    authorization: HTTPAuthorizationCredentials = Depends(bearer_verify),
) -> dict[str, Any]:
    try:
        payload = jwt.decode(
            authorization.credentials,
            SECRET_KEY,  # type: ignore[arg-type]
            algorithms=[ALGORITHM],  # type: ignore[list-item]
        )
        return payload
    except JWTError:
        raise HTTPException(status_code=401, detail="Unauthorized")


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
    request: LoginRequest, db: psycopg.Connection = Depends(get_db)
) -> dict[str, Any]:
    login_id = request.login_id.strip()
    if request.role == "faculty":
        cursor = db.cursor()
        try:
            cursor.execute(
                """
                SELECT faculty_id, teacher_name, email, password_hash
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
        exp = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(
            hours=12
        )
        token_payload = {"faculty_id": faculty_id, "role": "faculty", "exp": exp}
        token = jwt.encode(
            token_payload,
            SECRET_KEY,  # type: ignore[arg-type]
            algorithm=ALGORITHM,  # type: ignore[arg-type]
        )
        return {
            "message": "welcome to faculty login page",
            "role": "faculty",
            "faculty_id": faculty_id,
            "teacher_name": result[1],
            "email": result[2],
            "access_token": token,
        }

    if request.role == "student":
        cursor = db.cursor()
        try:
            cursor.execute(
                """
                SELECT enrollment_no, student_name, password_hash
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

        exp = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(
            hours=12
        )
        token_payload = {"enrollment_no": result[0], "role": "student", "exp": exp}
        token = jwt.encode(
            token_payload,
            SECRET_KEY,  # type: ignore[arg-type]
            algorithm=ALGORITHM,  # type: ignore[arg-type]
        )
        return {
            "message": "welcome to student login page",
            "role": "student",
            "enrollment_no": result[0],
            "student_name": result[1],
            "access_token": token,
        }

    raise HTTPException(status_code=400, detail="Invalid role")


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


def _build_qr_image(token: str) -> Any:
    qr = qrcode.QRCode()
    qr.add_data(token)
    qr.make()
    return qr.make_image()


@app.post("/attendance/session/start")
def start_session(
    assignment_id: int,
    payload: dict[str, Any] = Depends(jwt_auth),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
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
                (assignment_id, session_token, session_date, started_at, status)
            VALUES (%s, %s, %s, %s, %s)
            RETURNING session_id;
            """,
            (assignment_id, token, session_date, started_at, status),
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
                ) AS total_eligible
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

        faculty_id = session_row[16]
        class_id = session_row[17]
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
                a.marked_at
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
                "marked_at": _format_hhmm(row[6]),
            }
            for row in student_rows
        ]
        return {
            "session": _build_session_dict(session_row[:16]),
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
            WHERE enrollment_no = %s;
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
            "marked_at": _format_hhmm(marked_time),
        }
    except Error:
        db.rollback()
        raise
    finally:
        cursor.close()


@app.post("/student/attendance/mark")
def attendance_mark(
    token: str,
    payload: dict[str, Any] = Depends(jwt_auth),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, str]:
    if payload.get("role") != "student":
        raise HTTPException(
            status_code=403, detail="not allowed to perform this action"
        )

    enrollment_no = payload.get("enrollment_no")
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
                sub.subject_name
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

        session_id, status, req_class_id, req_lab_batch, subject_id, subject_name = (
            session_row
        )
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

        marked_time = _now_in_app_tz().time()
        cursor.execute(
            """
            INSERT INTO attendance (session_id, enrollment_no, status, marked_at)
            VALUES (%s, %s, %s, %s);
            """,
            (session_id, enrollment_no, "PRESENT", marked_time),
        )
        db.commit()

        return {
            "message": "Attendance marked",
            "subject": f"{subject_id} · {subject_name}",
            "marked_at": marked_time.strftime("%I:%M %p"),
        }
    except UniqueViolation:
        db.rollback()
        raise HTTPException(
            status_code=409, detail="Attendance already marked for this session"
        )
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
    payload: dict[str, Any] = Depends(require_student),
    db: psycopg.Connection = Depends(get_db),
) -> dict[str, Any]:
    enrollment_no = payload["enrollment_no"]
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

        profile = {
            "enrollment_no": profile_row[0],
            "student_name": profile_row[1],
            "roll_no": int(profile_row[2]),
            "class_id": int(profile_row[3]),
            "branch": profile_row[4],
            "section": profile_row[5],
            "lab_batch": profile_row[6],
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
                a.status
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
                s.session_token,
                ta.subject_id,
                sub.subject_name,
                f.teacher_name,
                ta.room_no,
                ta.lab_batch,
                s.session_date,
                s.started_at,
                a.marked_at,
                a.status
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
                "session_token": row[2],
                "subject_id": row[3],
                "subject_name": row[4],
                "teacher_name": row[5],
                "room_no": row[6],
                "lab_batch": row[7],
                "session_date": str(row[8]),
                "started_at": _format_hhmm(row[9]),
                "marked_at": _format_ampm(row[10]),
                "status": row[11],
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
            "overall": overall,
            "active_sessions": active_sessions,
            "subjects": subjects,
            "history": history,
        }
    finally:
        cursor.close()
