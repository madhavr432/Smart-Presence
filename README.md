# Smart Presence 📱

**A smart attendance management system designed to simplify and digitize classroom attendance.**

## 📌 Overview

Smart Presence is an attendance management project built to make classroom attendance more convenient, accurate, and organized.

The project provides a **FastAPI** backend connected to a **PostgreSQL** database along with **Next.js** web dashboards for faculty and students to authenticate users, manage QR-based and BLE-proximity-verified attendance sessions, manually override records, and track student attendance. A native mobile application and extended analytics are planned for future development.

## ✨ Features

### Implemented (Backend & Web Dashboards)

- **FastAPI REST API** with interactive OpenAPI/Swagger documentation and `/health` readiness check
- **PostgreSQL integration** using `psycopg` and `psycopg-pool` (`ConnectionPool`, supporting `DATABASE_URL` or `DB_*` parameters)
- **Role-based JWT authentication** (`faculty` and `student`) with `bcrypt` password verification
- **Attendance session lifecycle**:
  - Faculty can view teaching assignments, open a QR-based attendance session for an assigned class/lab batch, inspect live session rosters, and manually override attendance (`PRESENT`/`ABSENT`)
  - Automatic QR-code PNG generation and retrieval for active sessions
  - Students can view their dashboard (`active_sessions`, per-subject summaries, and attendance history) and mark themselves `PRESENT` using the session token, validated against their `class_id` and `lab_batch` (with duplicate submission protection)
  - Closing a session automatically marks remaining eligible students `ABSENT`, records `closed_at`, and deletes the temporary QR image
- **Next.js Web Dashboards** (`frontend/faculty/` and `frontend/student/`), including live rear-camera & photo QR scanning (`jsqr`), PWA support, **Bluetooth Low Energy (BLE) classroom proximity verification** (Web Bluetooth GATT scan + Windows `start_ble_beacon.ps1` broadcaster), in-app password changes, and **WebAuthn device fingerprint / Face ID verification** (`student_passkeys`, 1-device-per-student binding, and faculty-only passkey reset)

### Planned Features

- React Native mobile application using Expo
- Extended analytics & automated test suite
- Improved session security (e.g., expiring/rotating QR tokens)

*Feature availability depends on implementation and testing progress.*

## 🛠️ Technology Stack

| Technology | Purpose |
|---|---|
| Python | Backend programming language |
| FastAPI | Backend API framework |
| Uvicorn | ASGI server |
| PostgreSQL | Relational database |
| Psycopg & Psycopg Pool | PostgreSQL database adapter & connection pool (`psycopg-pool`) |
| `python-jose` | JWT token creation and verification |
| `bcrypt` | Password hashing and verification |
| `qrcode` / Pillow | Session QR-code image generation |
| `python-dotenv` | Environment variable loading from `.env` |
| `webauthn` / `@simplewebauthn/browser` | Server-verified WebAuthn platform biometric passkeys |
| Next.js, React & Tailwind CSS | Faculty & Student web dashboards (`frontend/faculty/`, `frontend/student/`) |
| React Native & Expo | Planned mobile application |
| Web Bluetooth & WinRT GATT | Classroom BLE proximity verification (Android Chrome / laptop; QR + biometric fallback for iOS) |

## 📂 Project Structure

```text
Smart-Presence/
├── backend/
│   ├── qr_codes/          # Generated QR-code PNGs (created at runtime, gitignored)
│   ├── database.py        # PostgreSQL connection utilities & FastAPI dependency
│   └── main.py            # FastAPI application and API endpoints
├── database/
│   ├── sample_data.sql    # Sample database records
│   └── schema.sql         # PostgreSQL database schema
├── frontend/
│   ├── faculty/           # Next.js Faculty Dashboard (default port 3000)
│   └── student/           # Next.js Student Dashboard (default port 3001)
├── .gitignore
├── README.md
├── render.yaml            # Render deployment configuration
├── requirements.txt       # Python backend dependencies
├── start_all.ps1          # Helper script to start backend + both frontends locally
└── start_ble_beacon.ps1   # Windows WinRT BLE GATT beacon script for classroom laptop proximity
```

## 🗄️ Database Schema

Defined in `database/schema.sql`, the PostgreSQL schema includes:

| Table | Description |
|---|---|
| `faculty` | Faculty accounts (`faculty_id`, `teacher_name`, `email`, `password_hash`, `token_version`) |
| `subjects` | Course subjects (`subject_id`, `subject_name`) |
| `classes` | Class sections (`class_id`, `branch`, `section`) |
| `students` | Student records (`enrollment_no`, `student_name`, `roll_no`, `class_id`, `lab_batch`, `password_hash`, `token_version`) |
| `teaching_assignment` | Links faculty, classes, subjects, schedules, rooms, and optional `lab_batch` |
| `attendance_session` | Session metadata (`session_id`, `assignment_id`, `session_token`, `session_date`, `started_at`, `closed_at`, `status`, `ble_required`, `ble_strict`, `ble_beacon_name`, `ble_service_uuid`) |
| `attendance` | Attendance records (`attendance_id`, `session_id`, `enrollment_no`, `status`, `marked_at`, `ble_verified`, `ble_device_name`, `ble_rssi`) |
| `student_passkeys` | Bound WebAuthn device passkeys (`passkey_id`, `enrollment_no`, `credential_id`, `public_key`, `sign_count`, `rp_id`, `device_label`, `created_at`) |
| `webauthn_challenges` | Short-lived single-use WebAuthn challenges (`challenge_id`, `enrollment_no`, `purpose`, `challenge`, `rp_id`, `origin`, `expires_at`, `used`) |

## 🔌 API Endpoints

All protected endpoints expect an `Authorization: Bearer <access_token>` header obtained from `/auth/login`.

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/` | Public | Backend welcome message |
| `GET` | `/health` | Public | Verifies API and PostgreSQL database connectivity |
| `GET` | `/students/count` | Public | Returns total student count |
| `POST` | `/auth/login` | Public | Authenticates `faculty` (via `email`) or `student` (via `enrollment_no`) and returns a JWT |
| `POST` | `/auth/change-password` | Authenticated | Updates the current faculty or student password after verifying the existing password |
| `GET` | `/protected` | Authenticated | Returns decoded JWT payload |
| `GET` | `/faculty/me` | Faculty | Returns the authenticated faculty member's profile |
| `GET` | `/faculty/assignments` | Faculty | Lists the faculty member's teaching assignments and enrolled student counts |
| `GET` | `/faculty/classes/{class_id}/students` | Faculty | Lists students in a class roster along with aggregate attendance & passkey status |
| `GET` | `/faculty/students/{enrollment_no}/attendance` | Faculty | Returns day-wise and subject-wise attendance history for a student in the faculty member's classes |
| `POST` | `/attendance/session/start` | Faculty | Starts an `OPEN` attendance session for `assignment_id` and generates its QR code |
| `GET` | `/attendance/session/qr/{token}` | Faculty | Returns the generated QR-code PNG (`image/png`) for the session |
| `POST` | `/attendance/session/close` | Faculty | Marks remaining eligible students `ABSENT`, sets session to `CLOSED`, and removes the QR image |
| `GET` | `/attendance/sessions` | Faculty | Lists attendance sessions for the faculty member (optional `?status=OPEN\|CLOSED`) |
| `GET` | `/attendance/session/{token}/roster` | Faculty | Returns session metadata and full student roster with attendance status |
| `POST` | `/attendance/session/{token}/override` | Faculty | Manually sets or updates a student's attendance (`PRESENT`/`ABSENT`) for the session |
| `POST` | `/faculty/students/{enrollment_no}/biometric/reset` | Faculty | Resets a student's bound device passkey so they can enroll a new device |
| `POST` | `/student/biometric/register/options` | Student | Generates WebAuthn registration options (enforcing 1 bound passkey per site) |
| `POST` | `/student/biometric/register/verify` | Student | Verifies WebAuthn registration and binds the device passkey |
| `DELETE` | `/student/biometric/passkeys/{passkey_id}` | Student | Blocked (`403`) — students must request faculty reset to change devices |
| `POST` | `/student/biometric/assert/options` | Student | Generates a single-use WebAuthn biometric assertion challenge before check-in |
| `POST` | `/student/attendance/mark` | Student | Verifies biometric assertion and marks the student `PRESENT` for an eligible `OPEN` session |
| `GET` | `/student/me` | Student | Returns the authenticated student's profile |
| `GET` | `/student/session/requirements` | Student | Resolves BLE proximity requirements (`ble_required`, `ble_strict`, `ble_beacon_name`, `ble_service_uuid`) for a scanned `token` |
| `GET` | `/student/dashboard` | Student | Returns student profile, overall summary, active sessions, subject breakdown, and history |

## ⚙️ Getting Started

### Prerequisites

- Python 3
- PostgreSQL
- Git

### 1. Clone the Repository

```bash
git clone https://github.com/madhavr432/Smart-Presence.git
cd Smart-Presence
```

### 2. Create and Activate a Virtual Environment

On Windows (PowerShell):

```powershell
python -m venv venv
.\venv\Scripts\Activate.ps1
```

On Windows (Command Prompt):

```cmd
python -m venv venv
venv\Scripts\activate.bat
```

### 3. Install Dependencies

Install the backend dependencies from `requirements.txt`:

```bash
pip install -r requirements.txt
```

To run the Next.js web dashboards locally, also install Node.js dependencies in `frontend/faculty` and `frontend/student`:

```bash
npm --prefix frontend/faculty install
npm --prefix frontend/student install
```

### 4. Configure Environment Variables

Create a `.env` file in the project root with the variables expected by `backend/main.py` and `backend/database.py`:

```dotenv
SECRET_KEY=your_random_secret_key
ALGORITHM=HS256
DB_HOST=localhost
DB_PORT=5432
DB_NAME=smart_presence
DB_USER=your_database_user
DB_PASSWORD=your_database_password
# Optional:
# DATABASE_URL=postgresql://user:password@host:5432/smart_presence
# APP_TIMEZONE=Asia/Kolkata
# CORS_ORIGINS=http://localhost:3000,http://localhost:3001
# CORS_ORIGIN_REGEX=^https://smart-presence-.*\.vercel\.app$
# WEBAUTHN_ORIGIN=https://smart-presence-gwjf.vercel.app
# WEBAUTHN_RP_ID=smart-presence-gwjf.vercel.app
# REQUIRE_BIOMETRIC_ATTENDANCE=true
# RATE_LIMIT_ENABLED=true
```

Use your own local values and never commit `.env` to version control.

- `RATE_LIMIT_ENABLED` defaults to `true`, enforcing in-memory sliding-window limits on `/auth/login` (`60/60s` per client IP and `20/60s` per `ip:role:login_id`), `/auth/change-password` (`10/60s`), biometric options (`20/60s` and `30/60s`), and `/student/attendance/mark` (`30/60s`). Set `RATE_LIMIT_ENABLED=false` only when running automated test suites.
- Client IP detection behind reverse proxies checks `CF-Connecting-IP` first, then the rightmost entry in `X-Forwarded-For` (appended by trusted reverse proxies such as Render to prevent client-header spoofing), then `X-Real-IP`, and finally the direct socket address.

### 5. Set Up the Database

Create a PostgreSQL database named `smart_presence`, then apply the schema from the project root:

```bash
psql -U postgres -d smart_presence -f database/schema.sql
```

### 6. Load Sample Data (Optional)

To insert sample development records into an empty database:

```bash
psql -U postgres -d smart_presence -f database/sample_data.sql
```

Review the script before running it to avoid duplicate records or conflicting IDs.

### 7. Run the Application

From the project root, start the FastAPI backend:

```bash
uvicorn backend.main:app --reload
```

Or on Windows PowerShell, launch the backend and both Next.js dashboards together:

```powershell
.\start_all.ps1
```

To broadcast the classroom BLE proximity GATT beacon (`9f3a0001-7b4c-4d2e-9a10-5c8e00101001`) from a Windows laptop:

```powershell
.\start_ble_beacon.ps1
```

Open the interactive API docs at:

http://127.0.0.1:8000/docs

## 🔐 Security

- Keep `.env`, secret keys, and database credentials private (`.env` is gitignored).
- Use strong, randomly generated values for `SECRET_KEY`.
- Store only `bcrypt`-hashed passwords in the database; never store plaintext passwords.
- Do not publish real personal student or faculty data; use fictional data for development and demos.
- Enforce role, assignment ownership, class/lab-batch eligibility, and session state checks on the backend.
- Use smartphone biometric APIs rather than collecting raw fingerprint data.

## 🗺️ Development Roadmap

- [x] Initial project structure
- [x] PostgreSQL database schema & sample data
- [x] Core FastAPI backend & JWT authentication
- [x] QR-code attendance session workflow
- [x] Web dashboards (Faculty & Student Next.js apps)
- [x] Add `requirements.txt` / dependency lockfile
- [x] Add smartphone biometric authentication (WebAuthn platform passkeys)
- [ ] Complete end-to-end backend API verification & automated tests
- [ ] Develop the React Native mobile application (Expo)
- [ ] Connect the mobile application to the backend
- [x] Implement Bluetooth Low Energy (BLE) proximity verification (Android Chrome / laptop Web Bluetooth + Windows beacon, with QR + biometric fallback on iOS)
- [x] Implement attendance history and reports
- [ ] Test the complete system on Android devices

## 🤝 Contributing

Suggestions, bug reports, and improvements are welcome.

1. Fork the repository.
2. Create a branch for your changes.
3. Make and test your changes.
4. Submit a pull request describing your contribution.

## 📄 License

A license has not been selected yet. Add a license when you decide how others may use, modify, and distribute this project.

**Smart Presence — making attendance management smarter, one step at a time.**
