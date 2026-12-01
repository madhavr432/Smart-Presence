# Smart Presence 📱

**A smart attendance management system designed to simplify and digitize classroom attendance.**

## 📌 Overview

Smart Presence is an attendance management project built to make classroom attendance more convenient, accurate, and organized.

The project currently provides a **FastAPI** backend connected to a **PostgreSQL** database to authenticate faculty and students, manage attendance sessions, generate session QR codes, and record student attendance. A mobile application and additional proximity/biometric verification methods are planned for future development.

## ✨ Features

### Implemented (Backend)

- **FastAPI REST API** with interactive OpenAPI/Swagger documentation
- **PostgreSQL integration** using `psycopg`
- **Role-based JWT authentication** (`faculty` and `student`) with `bcrypt` password verification
- **Attendance session lifecycle**:
  - Faculty can open a QR-based attendance session for an assigned class/lab batch
  - Automatic QR-code PNG generation and retrieval for active sessions
  - Students can mark themselves `PRESENT` using the session token, validated against their `class_id` and `lab_batch` (with duplicate submission protection)
  - Closing a session automatically marks remaining eligible students `ABSENT`, records `closed_at`, and deletes the temporary QR image

### Planned Features

- React Native mobile application using Expo
- Smartphone biometric authentication using supported device APIs
- Bluetooth Low Energy (BLE) proximity verification
- Attendance history and reports
- Improved session security (e.g., expiring/rotating QR tokens)

*Feature availability depends on implementation and testing progress.*

## 🛠️ Technology Stack

| Technology | Purpose |
|---|---|
| Python | Backend programming language |
| FastAPI | Backend API framework |
| Uvicorn | ASGI server |
| PostgreSQL | Relational database |
| Psycopg | PostgreSQL database adapter |
| `python-jose` | JWT token creation and verification |
| `bcrypt` | Password hashing and verification |
| `qrcode` / Pillow | Session QR-code image generation |
| `python-dotenv` | Environment variable loading from `.env` |
| React Native & Expo | Planned mobile application |
| Bluetooth Low Energy (BLE) | Planned proximity verification |

## 📂 Project Structure

```text
Smart-Presence/
├── backend/
│   ├── qr_codes/          # Generated QR-code PNGs (created at runtime, gitignored)
│   ├── database.py        # PostgreSQL connection setup
│   └── main.py            # FastAPI application and API endpoints
├── database/
│   ├── sample_data.sql    # Sample database records
│   └── schema.sql         # PostgreSQL database schema
├── .gitignore
└── README.md
```

## 🗄️ Database Schema

Defined in `database/schema.sql`, the PostgreSQL schema includes:

| Table | Description |
|---|---|
| `faculty` | Faculty accounts (`faculty_id`, `teacher_name`, `email`, `password_hash`) |
| `subjects` | Course subjects (`subject_id`, `subject_name`) |
| `classes` | Class sections (`class_id`, `branch`, `section`) |
| `students` | Student records (`enrollment_no`, `student_name`, `roll_no`, `class_id`, `lab_batch`, `password_hash`) |
| `teaching_assignment` | Links faculty, classes, subjects, schedules, rooms, and optional `lab_batch` |
| `attendance_session` | Session metadata (`session_id`, `assignment_id`, `session_token`, `session_date`, `started_at`, `closed_at`, `status`) |
| `attendance` | Attendance records (`attendance_id`, `session_id`, `enrollment_no`, `status`, `marked_at`) |

## 🔌 API Endpoints

All protected endpoints expect an `Authorization: Bearer <access_token>` header obtained from `/auth/login`.

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/` | Public | Backend health/welcome message |
| `GET` | `/students/count` | Public | Returns total student count |
| `POST` | `/auth/login` | Public | Authenticates `faculty` (via `email`) or `student` (via `enrollment_no`) and returns a JWT |
| `GET` | `/protected` | Authenticated | Returns decoded JWT payload |
| `POST` | `/attendance/session/start` | Faculty | Starts an `OPEN` attendance session for `assignment_id` and generates its QR code |
| `GET` | `/attendance/session/qr/{token}` | Faculty | Returns the generated QR-code PNG (`image/png`) for the session |
| `POST` | `/student/attendance/mark` | Student | Marks the student `PRESENT` for an `OPEN` session matching their class/lab batch |
| `POST` | `/attendance/session/close` | Faculty | Marks remaining eligible students `ABSENT`, sets session to `CLOSED`, and removes the QR image |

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

Install the backend dependencies (the repository does not currently include a `requirements.txt` file):

```bash
pip install fastapi uvicorn psycopg python-jose qrcode[pil] bcrypt python-dotenv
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
```

Use your own local values and never commit `.env` to version control.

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

### 7. Run the Backend

Because `backend/main.py` imports `database` directly (`from database import conn`), run Uvicorn from inside the `backend/` directory:

```bash
cd backend
uvicorn main:app --reload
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
- [ ] Complete end-to-end backend API verification & automated tests
- [ ] Add `requirements.txt` / dependency lockfile
- [ ] Develop the React Native mobile application (Expo)
- [ ] Connect the mobile application to the backend
- [ ] Explore Bluetooth Low Energy (BLE) proximity verification
- [ ] Add smartphone biometric authentication
- [ ] Implement attendance history and reports
- [ ] Test the complete system on Android devices

## 🤝 Contributing

Suggestions, bug reports, and improvements are welcome.

1. Fork the repository.
2. Create a branch for your changes.
3. Make and test your changes.
4. Submit a pull request describing your contribution.

## 📄 License

A license has not been selected yet. Add a license when you decide how others may use, modify, and distribute this project.

---

**Smart Presence — making attendance management smarter, one step at a time.**
