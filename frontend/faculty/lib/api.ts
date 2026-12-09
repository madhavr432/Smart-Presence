export type AttendanceStatus = "PRESENT" | "ABSENT" | "PENDING"
export type SessionStatus = "OPEN" | "CLOSED"

export type BleSessionConfig = {
  ble_required: boolean
  ble_strict: boolean
  ble_beacon_name: string | null
  ble_service_uuid: string | null
}

export type FacultyProfile = {
  faculty_id: number
  faculty_name: string
  email: string
  department?: string | null
}

export type Assignment = {
  assignment_id: number
  faculty_id: number
  subject_id: string
  subject_name: string
  class_id: number
  branch: string
  section: string
  lab_batch: string | null
  class_day: string
  start_time: string
  end_time: string
  room_no: string
  enrolled: number
}

export type Student = {
  enrollment_no: string
  student_name: string
  roll_no: number
  class_id: number
  lab_batch: string | null
  status: AttendanceStatus
  marked_at: string | null
  ble_verified?: boolean
  ble_device_name?: string | null
  ble_rssi?: number | null
}

export type AttendanceSession = {
  session_id: number
  assignment_id: number
  session_token: string
  session_date: string
  started_at: string
  closed_at: string | null
  status: SessionStatus
  ble_required?: boolean
  ble_strict?: boolean
  ble_beacon_name?: string | null
  ble_service_uuid?: string | null
}

export type SessionRecord = AttendanceSession & {
  subject_id?: string
  subject_name: string
  branch_section: string
  lab_batch: string | null
  present: number
  absent: number
  pending?: number
  total_eligible?: number
}

export type ClassStudentSummary = {
  enrollment_no: string
  student_name: string
  roll_no: number
  class_id: number
  lab_batch: string | null
  biometric_enrolled: boolean
  device_label: string | null
  attended: number
  missed: number
  total: number
  attendance_pct: number
}

export type FacultyClassRoster = {
  class_info: {
    class_id: number
    branch: string
    section: string
  }
  students: ClassStudentSummary[]
}

export type StudentSubjectBreakdown = {
  subject_id: string
  subject_name: string
  attended: number
  missed: number
  total: number
  percentage: number
}

export type StudentDayWiseRecord = {
  attendance_id: number | null
  session_id: number
  session_token: string
  assignment_id: number
  subject_id: string
  subject_name: string
  room_no: string
  lab_batch: string | null
  session_date: string
  started_at: string
  closed_at: string | null
  session_status: SessionStatus
  status: AttendanceStatus
  marked_at: string | null
  ble_verified?: boolean
  ble_device_name?: string | null
}

export type StudentPasskey = {
  passkey_id?: number
  credential_id?: string
  device_label: string | null
  created_at?: string | null
  last_used_at?: string | null
}

export type FacultyStudentAttendanceDetail = {
  student: {
    enrollment_no: string
    student_name: string
    roll_no: number
    class_id: number
    branch: string
    section: string
    lab_batch: string | null
    biometric_enrolled: boolean
    passkeys: StudentPasskey[]
  }
  summary: {
    attended: number
    missed: number
    total: number
    percentage: number
  }
  subject_breakdown: StudentSubjectBreakdown[]
  day_wise: StudentDayWiseRecord[]
}

export class ApiError extends Error {
  status: number
  detail: string

  constructor(status: number, detail: string) {
    super(detail)
    this.name = "ApiError"
    this.status = status
    this.detail = detail
  }
}

export const mockFacultyProfile: FacultyProfile = {
  faculty_id: 1,
  faculty_name: "Test Faculty One",
  email: "faculty1@example.com",
  department: "Computer Science & Engineering",
}

export const assignments: Assignment[] = [
  { assignment_id: 1, faculty_id: 1, subject_id: "CS101", subject_name: "Programming Fundamentals", class_id: 101, branch: "CSE", section: "A", lab_batch: "A1", class_day: "Monday", start_time: "09:00", end_time: "10:00", room_no: "Room 101", enrolled: 30 },
  { assignment_id: 2, faculty_id: 1, subject_id: "CS102", subject_name: "Database Management Systems", class_id: 102, branch: "CSE", section: "B", lab_batch: null, class_day: "Monday", start_time: "10:15", end_time: "11:15", room_no: "Room 204", enrolled: 42 },
  { assignment_id: 3, faculty_id: 1, subject_id: "CS101", subject_name: "Programming Fundamentals", class_id: 102, branch: "CSE", section: "B", lab_batch: "B1", class_day: "Tuesday", start_time: "11:30", end_time: "12:30", room_no: "Lab 03", enrolled: 28 },
  { assignment_id: 4, faculty_id: 1, subject_id: "CS102", subject_name: "Database Management Systems", class_id: 101, branch: "CSE", section: "A", lab_batch: null, class_day: "Tuesday", start_time: "14:00", end_time: "15:00", room_no: "Room 108", enrolled: 36 },
]

const DEMO_NAMES = [
  "Aarav Sharma",
  "Ananya Patel",
  "Vihaan Reddy",
  "Diya Iyer",
  "Arjun Nair",
  "Myra Kapoor",
  "Ishaan Gupta",
  "Saanvi Rao",
  "Kabir Mehta",
  "Aadhya Singh",
  "Rohan Verma",
  "Kiara Joshi",
  "Aditya Kulkarni",
  "Meera Menon",
]

const DEMO_DEVICES = [
  "Pixel 8 · Chrome Android",
  "iPhone 15 · Safari Passkey",
  "Galaxy S24 · Android Biometric",
  "OnePlus 12 · Chrome Android",
  "iPhone 14 Pro · Face ID",
]

export const mockStudents: Student[] = Array.from({ length: 30 }, (_, index) => {
  const isPresent = index < 21
  const bleVerified = isPresent && index < 18
  return {
    enrollment_no: `TEST${String(index + 1).padStart(3, "0")}`,
    student_name: DEMO_NAMES[index % 10],
    roll_no: 9001 + index,
    class_id: 101,
    lab_batch: index < 15 ? "A1" : "A2",
    status: isPresent ? "PRESENT" : index < 27 ? "PENDING" : "ABSENT",
    marked_at: isPresent ? `09:${String(12 + (index % 42)).padStart(2, "0")}` : null,
    ble_verified: bleVerified,
    ble_device_name: bleVerified ? "SmartPresence-Room101" : null,
    ble_rssi: bleVerified ? -54 - (index % 16) : null,
  }
})

export const mockHistory: SessionRecord[] = [
  {
    session_id: 2401,
    assignment_id: 1,
    subject_id: "CS101",
    session_token: "DEMO-SESSION-001",
    session_date: "2026-06-18",
    started_at: "09:02",
    closed_at: "09:58",
    status: "CLOSED",
    subject_name: "Programming Fundamentals",
    branch_section: "CSE - A",
    lab_batch: "A1",
    present: 24,
    absent: 6,
    ble_required: true,
    ble_strict: false,
    ble_beacon_name: "SmartPresence-Room101",
  },
  {
    session_id: 2398,
    assignment_id: 2,
    subject_id: "CS102",
    session_token: "DEMO-SESSION-002",
    session_date: "2026-06-17",
    started_at: "10:16",
    closed_at: "11:12",
    status: "CLOSED",
    subject_name: "Database Management Systems",
    branch_section: "CSE - B",
    lab_batch: null,
    present: 38,
    absent: 4,
    ble_required: true,
    ble_strict: true,
    ble_beacon_name: "SmartPresence-Room204",
  },
  {
    session_id: 2391,
    assignment_id: 3,
    subject_id: "CS101",
    session_token: "DEMO-SESSION-003",
    session_date: "2026-06-16",
    started_at: "11:31",
    closed_at: "12:26",
    status: "CLOSED",
    subject_name: "Programming Fundamentals",
    branch_section: "CSE - B",
    lab_batch: "B1",
    present: 25,
    absent: 3,
    ble_required: true,
    ble_strict: false,
    ble_beacon_name: "SmartPresence-Lab03",
  },
  {
    session_id: 2384,
    assignment_id: 4,
    subject_id: "CS102",
    session_token: "DEMO-SESSION-004",
    session_date: "2026-06-15",
    started_at: "14:04",
    closed_at: "14:57",
    status: "CLOSED",
    subject_name: "Database Management Systems",
    branch_section: "CSE - A",
    lab_batch: null,
    present: 33,
    absent: 3,
    ble_required: false,
    ble_strict: false,
    ble_beacon_name: null,
  },
]

// In-memory demo state for interactive device resets & day-wise overrides in Demo Mode
const demoResetEnrollments = new Set<string>()
const demoDayWiseOverrides = new Map<string, { status: AttendanceStatus; marked_at: string | null }>()

type DemoRosterSeed = {
  enrollment_no: string
  student_name: string
  roll_no: number
  class_id: number
  branch: string
  section: string
  lab_batch: string | null
  initial_enrolled: boolean
  initial_device_label: string | null
}

const demoClassSeeds: Record<number, { branch: string; section: string; students: DemoRosterSeed[] }> = {
  101: {
    branch: "CSE",
    section: "A",
    students: Array.from({ length: 30 }, (_, index) => ({
      enrollment_no: `TEST${String(index + 1).padStart(3, "0")}`,
      student_name: DEMO_NAMES[index % 10],
      roll_no: 9001 + index,
      class_id: 101,
      branch: "CSE",
      section: "A",
      lab_batch: index < 15 ? "A1" : "A2",
      initial_enrolled: index % 6 !== 4,
      initial_device_label: index % 6 !== 4 ? DEMO_DEVICES[index % DEMO_DEVICES.length] : null,
    })),
  },
  102: {
    branch: "CSE",
    section: "B",
    students: Array.from({ length: 42 }, (_, index) => ({
      enrollment_no: `CSEB${String(index + 1).padStart(3, "0")}`,
      student_name: DEMO_NAMES[(index + 3) % DEMO_NAMES.length],
      roll_no: 9101 + index,
      class_id: 102,
      branch: "CSE",
      section: "B",
      lab_batch: index < 28 ? "B1" : "B2",
      initial_enrolled: index % 7 !== 5,
      initial_device_label: index % 7 !== 5 ? DEMO_DEVICES[(index + 1) % DEMO_DEVICES.length] : null,
    })),
  },
}

function findDemoStudentSeed(enrollmentNo: string): DemoRosterSeed | null {
  const normalized = enrollmentNo.trim().toUpperCase()
  for (const group of Object.values(demoClassSeeds)) {
    const match = group.students.find((item) => item.enrollment_no.toUpperCase() === normalized)
    if (match) return match
  }
  return null
}

function buildDemoDayWiseRecords(seed: DemoRosterSeed): StudentDayWiseRecord[] {
  const isClass101 = seed.class_id === 101
  const numericRollOffset = seed.roll_no % 10
  const baseSessions: Array<{
    session_id: number
    session_token: string
    assignment_id: number
    subject_id: string
    subject_name: string
    room_no: string
    lab_batch: string | null
    session_date: string
    started_at: string
    closed_at: string
    ble_beacon_name: string | null
  }> = isClass101
    ? [
        ...(seed.lab_batch === "A1"
          ? [
              {
                session_id: 2401,
                session_token: "DEMO-SESSION-001",
                assignment_id: 1,
                subject_id: "CS101",
                subject_name: "Programming Fundamentals",
                room_no: "Room 101",
                lab_batch: "A1",
                session_date: "2026-06-18",
                started_at: "09:02",
                closed_at: "09:58",
                ble_beacon_name: "SmartPresence-Room101",
              },
              {
                session_id: 2374,
                session_token: "DEMO-SESSION-105",
                assignment_id: 1,
                subject_id: "CS101",
                subject_name: "Programming Fundamentals",
                room_no: "Room 101",
                lab_batch: "A1",
                session_date: "2026-06-11",
                started_at: "09:01",
                closed_at: "09:55",
                ble_beacon_name: "SmartPresence-Room101",
              },
            ]
          : []),
        {
          session_id: 2384,
          session_token: "DEMO-SESSION-004",
          assignment_id: 4,
          subject_id: "CS102",
          subject_name: "Database Management Systems",
          room_no: "Room 108",
          lab_batch: null,
          session_date: "2026-06-15",
          started_at: "14:04",
          closed_at: "14:57",
          ble_beacon_name: null,
        },
        {
          session_id: 2368,
          session_token: "DEMO-SESSION-104",
          assignment_id: 4,
          subject_id: "CS102",
          subject_name: "Database Management Systems",
          room_no: "Room 108",
          lab_batch: null,
          session_date: "2026-06-09",
          started_at: "14:02",
          closed_at: "14:54",
          ble_beacon_name: "SmartPresence-Room108",
        },
        {
          session_id: 2359,
          session_token: "DEMO-SESSION-103",
          assignment_id: 4,
          subject_id: "CS102",
          subject_name: "Database Management Systems",
          room_no: "Room 108",
          lab_batch: null,
          session_date: "2026-06-05",
          started_at: "14:03",
          closed_at: "14:56",
          ble_beacon_name: "SmartPresence-Room108",
        },
        {
          session_id: 2348,
          session_token: "DEMO-SESSION-102",
          assignment_id: 4,
          subject_id: "CS102",
          subject_name: "Database Management Systems",
          room_no: "Room 108",
          lab_batch: null,
          session_date: "2026-06-02",
          started_at: "14:05",
          closed_at: "14:59",
          ble_beacon_name: null,
        },
      ]
    : [
        {
          session_id: 2398,
          session_token: "DEMO-SESSION-002",
          assignment_id: 2,
          subject_id: "CS102",
          subject_name: "Database Management Systems",
          room_no: "Room 204",
          lab_batch: null,
          session_date: "2026-06-17",
          started_at: "10:16",
          closed_at: "11:12",
          ble_beacon_name: "SmartPresence-Room204",
        },
        ...(seed.lab_batch === "B1"
          ? [
              {
                session_id: 2391,
                session_token: "DEMO-SESSION-003",
                assignment_id: 3,
                subject_id: "CS101",
                subject_name: "Programming Fundamentals",
                room_no: "Lab 03",
                lab_batch: "B1",
                session_date: "2026-06-16",
                started_at: "11:31",
                closed_at: "12:26",
                ble_beacon_name: "SmartPresence-Lab03",
              },
              {
                session_id: 2371,
                session_token: "DEMO-SESSION-203",
                assignment_id: 3,
                subject_id: "CS101",
                subject_name: "Programming Fundamentals",
                room_no: "Lab 03",
                lab_batch: "B1",
                session_date: "2026-06-10",
                started_at: "11:32",
                closed_at: "12:24",
                ble_beacon_name: "SmartPresence-Lab03",
              },
            ]
          : []),
        {
          session_id: 2365,
          session_token: "DEMO-SESSION-202",
          assignment_id: 2,
          subject_id: "CS102",
          subject_name: "Database Management Systems",
          room_no: "Room 204",
          lab_batch: null,
          session_date: "2026-06-12",
          started_at: "10:17",
          closed_at: "11:10",
          ble_beacon_name: "SmartPresence-Room204",
        },
        {
          session_id: 2352,
          session_token: "DEMO-SESSION-201",
          assignment_id: 2,
          subject_id: "CS102",
          subject_name: "Database Management Systems",
          room_no: "Room 204",
          lab_batch: null,
          session_date: "2026-06-08",
          started_at: "10:15",
          closed_at: "11:11",
          ble_beacon_name: null,
        },
      ]

  return baseSessions.map((item, idx) => {
    const overrideKey = `${item.session_token}::${seed.enrollment_no.toUpperCase()}`
    const override = demoDayWiseOverrides.get(overrideKey)
    const defaultPresent = (numericRollOffset + idx) % 5 !== 3
    const status: AttendanceStatus = override ? override.status : defaultPresent ? "PRESENT" : "ABSENT"
    const markedAt = override
      ? override.marked_at
      : status === "PRESENT"
        ? `${item.started_at.slice(0, 2)}:${String(Math.min(55, Number(item.started_at.slice(3, 5)) + 5 + ((numericRollOffset + idx) % 12))).padStart(2, "0")}`
        : null
    const bleVerified = status === "PRESENT" && Boolean(item.ble_beacon_name)

    return {
      attendance_id: item.session_id * 100 + (seed.roll_no % 100),
      session_id: item.session_id,
      session_token: item.session_token,
      assignment_id: item.assignment_id,
      subject_id: item.subject_id,
      subject_name: item.subject_name,
      room_no: item.room_no,
      lab_batch: item.lab_batch,
      session_date: item.session_date,
      started_at: item.started_at,
      closed_at: item.closed_at,
      session_status: "CLOSED",
      status,
      marked_at: markedAt,
      ble_verified: bleVerified,
      ble_device_name: bleVerified ? item.ble_beacon_name : null,
    }
  })
}

function summarizeDayWise(records: StudentDayWiseRecord[]): {
  summary: { attended: number; missed: number; total: number; percentage: number }
  subject_breakdown: StudentSubjectBreakdown[]
} {
  let attended = 0
  let missed = 0
  const bySubject = new Map<string, StudentSubjectBreakdown>()

  for (const row of records) {
    if (row.status === "PRESENT") attended += 1
    else if (row.status === "ABSENT") missed += 1

    const existing = bySubject.get(row.subject_id) ?? {
      subject_id: row.subject_id,
      subject_name: row.subject_name,
      attended: 0,
      missed: 0,
      total: 0,
      percentage: 0,
    }
    existing.total += 1
    if (row.status === "PRESENT") existing.attended += 1
    else if (row.status === "ABSENT") existing.missed += 1
    existing.percentage = existing.total > 0 ? Math.round((existing.attended / existing.total) * 100) : 0
    bySubject.set(row.subject_id, existing)
  }

  const total = records.length
  const percentage = total > 0 ? Math.round((attended / total) * 100) : 0
  return {
    summary: { attended, missed, total, percentage },
    subject_breakdown: Array.from(bySubject.values()),
  }
}

export const isDemoMode = process.env.NEXT_PUBLIC_DEMO_MODE === "true"
const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:8000").replace(/\/+$/, "")

let accessToken: string | null = null

export function setAccessToken(token: string | null) {
  accessToken = token
}

export function getAccessToken() {
  return accessToken
}

async function parseErrorDetail(response: Response): Promise<string> {
  const fallback = `Request failed (${response.status})`
  try {
    const text = await response.text()
    if (!text) return fallback
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed === "string") return parsed
    if (Array.isArray(parsed) && parsed.length > 0) {
      const first = parsed[0]
      if (typeof first === "string") return first
      if (first && typeof first === "object" && "msg" in first && typeof first.msg === "string") {
        return first.msg
      }
    }
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>
      if (typeof record.detail === "string") return record.detail
      if (Array.isArray(record.detail) && record.detail.length > 0) {
        const first = record.detail[0]
        if (first && typeof first === "object" && "msg" in first && typeof first.msg === "string") {
          return first.msg
        }
      }
      if (typeof record.message === "string") return record.message
    }
    return text
  } catch {
    return fallback
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${apiBase}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init?.headers,
      },
    })
  } catch {
    throw new ApiError(0, `Unable to reach Smart Presence API at ${apiBase}`)
  }

  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorDetail(response))
  }

  return response.json() as Promise<T>
}

export type LoginResult = {
  message: string
  faculty_id: number
  access_token: string
}

export async function loginFaculty(email: string, password: string, demoMode = isDemoMode): Promise<LoginResult> {
  if (demoMode) {
    accessToken = "demo-faculty-token"
    return { message: "Signed in to Demo Mode", faculty_id: mockFacultyProfile.faculty_id, access_token: accessToken }
  }

  const raw = await request<Record<string, unknown> | string[]>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ role: "faculty", login_id: email.trim(), password }),
  })

  if (Array.isArray(raw)) {
    throw new ApiError(401, raw[0] ?? "Invalid email or password")
  }

  const token = typeof raw.access_token === "string" ? raw.access_token : ""
  if (!token) {
    const detail = typeof raw.detail === "string" ? raw.detail : typeof raw.message === "string" ? raw.message : "Invalid email or password"
    throw new ApiError(401, detail)
  }

  accessToken = token
  return {
    message: typeof raw.message === "string" ? raw.message : "Authenticated",
    faculty_id: Number(raw.faculty_id ?? 0),
    access_token: token,
  }
}

export type ChangePasswordResult = {
  message: string
  access_token?: string
}

export async function changeFacultyPassword(
  currentPassword: string,
  newPassword: string,
  demoMode = isDemoMode,
): Promise<ChangePasswordResult> {
  if (demoMode) {
    await new Promise((resolve) => setTimeout(resolve, 250))
    return { message: "Password updated successfully (Demo)" }
  }

  const raw = await request<Partial<ChangePasswordResult>>("/auth/change-password", {
    method: "POST",
    body: JSON.stringify({
      current_password: currentPassword,
      new_password: newPassword,
    }),
  })

  const token =
    typeof raw.access_token === "string" && raw.access_token.trim()
      ? raw.access_token.trim()
      : undefined
  if (token) {
    accessToken = token
  }

  return {
    message: typeof raw.message === "string" && raw.message.trim() ? raw.message : "Password updated successfully",
    ...(token ? { access_token: token } : {}),
  }
}

export async function fetchFacultyProfile(demoMode = isDemoMode): Promise<FacultyProfile> {
  if (demoMode) return mockFacultyProfile
  const raw = await request<Partial<FacultyProfile> & { teacher_name?: string }>("/faculty/me")
  return {
    faculty_id: Number(raw.faculty_id ?? 0),
    faculty_name: raw.faculty_name ?? raw.teacher_name ?? "Faculty Member",
    email: raw.email ?? "",
    department: raw.department ?? null,
  }
}

export async function fetchAssignments(demoMode = isDemoMode): Promise<Assignment[]> {
  if (demoMode) return assignments
  const data = await request<Assignment[] | { assignments: Assignment[] }>("/faculty/assignments")
  const list = Array.isArray(data) ? data : (data.assignments ?? [])
  return list.map((item) => ({
    ...item,
    assignment_id: Number(item.assignment_id),
    faculty_id: Number(item.faculty_id ?? 0),
    class_id: Number(item.class_id ?? 0),
    enrolled: Number(item.enrolled ?? 0),
  }))
}

export async function fetchSessions(demoMode = isDemoMode): Promise<SessionRecord[]> {
  if (demoMode) return mockHistory
  const data = await request<SessionRecord[] | { sessions: SessionRecord[] }>("/attendance/sessions")
  const list = Array.isArray(data) ? data : (data.sessions ?? [])
  return list.map((item) => {
    const row = item as SessionRecord & { branch?: string; section?: string; total_eligible?: number }
    const branchSection = row.branch_section ?? (row.branch && row.section ? `${row.branch} - ${row.section}` : "Class")
    return {
      ...row,
      session_id: Number(row.session_id),
      assignment_id: Number(row.assignment_id),
      present: Number(row.present ?? 0),
      absent: Number(row.absent ?? 0),
      pending: row.pending !== undefined ? Number(row.pending) : undefined,
      total_eligible: row.total_eligible !== undefined ? Number(row.total_eligible) : undefined,
      branch_section: branchSection,
    }
  })
}

export type StartSessionResult = {
  message: string
  session_key: string
  session_id?: number
  assignment_id?: number
  session_date?: string
  started_at?: string
  status?: SessionStatus
  ble_required?: boolean
  ble_strict?: boolean
  ble_beacon_name?: string | null
  ble_service_uuid?: string | null
}

export async function startSession(
  assignmentId: number,
  demoMode = isDemoMode,
  bleConfig?: BleSessionConfig,
): Promise<StartSessionResult> {
  if (demoMode) {
    const now = new Date()
    const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
    return {
      message: "Session created",
      session_key: `DEMO-SESSION-${String(Date.now()).slice(-6)}`,
      session_id: Math.floor(Date.now() / 1000),
      assignment_id: assignmentId,
      session_date: localDate,
      started_at: now.toISOString(),
      status: "OPEN",
      ble_required: bleConfig?.ble_required ?? false,
      ble_strict: bleConfig?.ble_strict ?? false,
      ble_beacon_name: bleConfig?.ble_beacon_name ?? null,
      ble_service_uuid: bleConfig?.ble_service_uuid ?? null,
    }
  }
  return request<StartSessionResult>(
    `/attendance/session/start?assignment_id=${encodeURIComponent(String(assignmentId))}`,
    {
      method: "POST",
      ...(bleConfig ? { body: JSON.stringify(bleConfig) } : {}),
    },
  )
}

export async function fetchSessionQr(token: string, demoMode = isDemoMode): Promise<string | null> {
  if (demoMode) return null
  const response = await fetch(`${apiBase}/attendance/session/qr/${encodeURIComponent(token)}`, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  })
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorDetail(response))
  }
  return URL.createObjectURL(await response.blob())
}

export async function fetchSessionRoster(token: string, demoMode = isDemoMode): Promise<Student[]> {
  if (demoMode) return mockStudents
  const data = await request<Student[] | { roster?: Student[]; students?: Student[] }>(
    `/attendance/session/${encodeURIComponent(token)}/roster`,
  )
  const list = Array.isArray(data) ? data : (data.roster ?? data.students ?? [])
  return list.map((student) => ({
    ...student,
    roll_no: Number(student.roll_no),
    class_id: Number(student.class_id ?? 0),
    status: (student.status ?? "PENDING").toUpperCase() as AttendanceStatus,
    ble_verified: student.ble_verified !== undefined ? Boolean(student.ble_verified) : undefined,
    ble_device_name: student.ble_device_name ?? null,
    ble_rssi: student.ble_rssi !== undefined && student.ble_rssi !== null ? Number(student.ble_rssi) : null,
  }))
}

export async function closeSession(token: string, demoMode = isDemoMode) {
  if (demoMode) return { message: "Session closed" }
  return request<{ message: string }>(
    `/attendance/session/close?token=${encodeURIComponent(token)}`,
    { method: "POST" },
  )
}

export type OverrideAttendanceResult = {
  message?: string
  enrollment_no?: string
  status?: AttendanceStatus
  marked_at?: string | null
}

/**
 * Manually overrides a student's attendance status for an active or closed session.
 */
export async function overrideStudentAttendance(
  token: string,
  enrollmentNo: string,
  status: AttendanceStatus,
  demoMode = isDemoMode,
): Promise<OverrideAttendanceResult> {
  if (demoMode) {
    const now = new Date()
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`
    demoDayWiseOverrides.set(`${token}::${enrollmentNo.trim().toUpperCase()}`, {
      status,
      marked_at: hhmm,
    })
    return {
      message: `Marked ${enrollmentNo} as ${status}`,
      enrollment_no: enrollmentNo,
      status,
      marked_at: hhmm,
    }
  }
  return request<OverrideAttendanceResult>(
    `/attendance/session/${encodeURIComponent(token)}/override`,
    {
      method: "POST",
      body: JSON.stringify({
        enrollment_no: enrollmentNo,
        status,
      }),
    },
  )
}

export async function getStudentCount(demoMode = isDemoMode) {
  if (demoMode) return { count: 136 }
  return request<{ count: number }>("/students/count")
}

export type ResetPasskeyResult = {
  message: string
  enrollment_no: string
  removed_count: number
}

/**
 * Resets a student's bound device passkey/fingerprint so they can register a new phone.
 */
export async function resetStudentPasskey(
  enrollmentNo: string,
  demoMode = isDemoMode,
): Promise<ResetPasskeyResult> {
  const normalized = enrollmentNo.trim()
  if (demoMode) {
    await new Promise((resolve) => setTimeout(resolve, 250))
    const seed = findDemoStudentSeed(normalized)
    const key = normalized.toUpperCase()
    const hadDevice = seed ? seed.initial_enrolled && !demoResetEnrollments.has(key) : !demoResetEnrollments.has(key)
    demoResetEnrollments.add(key)
    return {
      message: "Device fingerprint reset successfully (Demo)",
      enrollment_no: normalized,
      removed_count: hadDevice ? 1 : 0,
    }
  }
  return request<ResetPasskeyResult>(
    `/faculty/students/${encodeURIComponent(normalized)}/biometric/reset`,
    { method: "POST" },
  )
}

/**
 * Fetches enrolled students and summary attendance/biometric status for a class (optionally scoped by assignment).
 */
export async function fetchClassStudents(
  classId: number,
  assignmentId?: number | null,
  demoMode = isDemoMode,
): Promise<FacultyClassRoster> {
  if (demoMode) {
    const classGroup = demoClassSeeds[classId] ?? demoClassSeeds[101]
    const matchingAssignment =
      assignmentId !== undefined && assignmentId !== null
        ? assignments.find((item) => item.assignment_id === assignmentId)
        : null
    const batchFilter = matchingAssignment?.lab_batch ?? null
    const matchingAssignmentIds = matchingAssignment
      ? new Set(
          assignments
            .filter(
              (item) =>
                item.class_id === matchingAssignment.class_id &&
                item.subject_id === matchingAssignment.subject_id &&
                (item.lab_batch ?? null) === (matchingAssignment.lab_batch ?? null),
            )
            .map((item) => item.assignment_id),
        )
      : null

    const filteredSeeds = batchFilter
      ? classGroup.students.filter((student) => student.lab_batch === batchFilter)
      : classGroup.students

    const students: ClassStudentSummary[] = filteredSeeds.map((seed) => {
      const dayWiseAll = buildDemoDayWiseRecords(seed)
      const dayWise =
        assignmentId !== undefined && assignmentId !== null
          ? matchingAssignment
            ? dayWiseAll.filter(
                (record) =>
                  matchingAssignmentIds?.has(record.assignment_id) ||
                  (record.subject_id === matchingAssignment.subject_id &&
                    (record.lab_batch ?? null) === (matchingAssignment.lab_batch ?? null)),
              )
            : []
          : dayWiseAll
      const { summary } = summarizeDayWise(dayWise)
      const isReset = demoResetEnrollments.has(seed.enrollment_no.toUpperCase())
      const enrolled = seed.initial_enrolled && !isReset

      return {
        enrollment_no: seed.enrollment_no,
        student_name: seed.student_name,
        roll_no: seed.roll_no,
        class_id: seed.class_id,
        lab_batch: seed.lab_batch,
        biometric_enrolled: enrolled,
        device_label: enrolled ? seed.initial_device_label : null,
        attended: summary.attended,
        missed: summary.missed,
        total: summary.total,
        attendance_pct: summary.percentage,
      }
    })

    return {
      class_info: {
        class_id: classId,
        branch: classGroup.branch,
        section: classGroup.section,
      },
      students,
    }
  }

  const query =
    assignmentId !== undefined && assignmentId !== null
      ? `?assignment_id=${encodeURIComponent(String(assignmentId))}`
      : ""
  const raw = await request<FacultyClassRoster>(
    `/faculty/classes/${encodeURIComponent(String(classId))}/students${query}`,
  )
  return {
    class_info: {
      class_id: Number(raw.class_info?.class_id ?? classId),
      branch: raw.class_info?.branch ?? "Class",
      section: raw.class_info?.section ?? "",
    },
    students: (raw.students ?? []).map((student) => ({
      ...student,
      roll_no: Number(student.roll_no),
      class_id: Number(student.class_id ?? classId),
      lab_batch: student.lab_batch ?? null,
      biometric_enrolled: Boolean(student.biometric_enrolled),
      device_label: student.device_label ?? null,
      attended: Number(student.attended ?? 0),
      missed: Number(student.missed ?? 0),
      total: Number(student.total ?? 0),
      attendance_pct: Number(student.attendance_pct ?? 0),
    })),
  }
}

/**
 * Fetches full day-wise attendance history, subject breakdown, and passkey status for a student.
 */
export async function fetchFacultyStudentAttendance(
  enrollmentNo: string,
  demoMode = isDemoMode,
): Promise<FacultyStudentAttendanceDetail> {
  const normalized = enrollmentNo.trim()
  if (demoMode) {
    const seed =
      findDemoStudentSeed(normalized) ?? {
        enrollment_no: normalized,
        student_name: "Demo Student",
        roll_no: 9099,
        class_id: 101,
        branch: "CSE",
        section: "A",
        lab_batch: "A1",
        initial_enrolled: true,
        initial_device_label: "Pixel 8 · Chrome Android",
      }
    const dayWise = buildDemoDayWiseRecords(seed)
    const { summary, subject_breakdown } = summarizeDayWise(dayWise)
    const isReset = demoResetEnrollments.has(seed.enrollment_no.toUpperCase())
    const enrolled = seed.initial_enrolled && !isReset

    return {
      student: {
        enrollment_no: seed.enrollment_no,
        student_name: seed.student_name,
        roll_no: seed.roll_no,
        class_id: seed.class_id,
        branch: seed.branch,
        section: seed.section,
        lab_batch: seed.lab_batch,
        biometric_enrolled: enrolled,
        passkeys:
          enrolled && seed.initial_device_label
            ? [
                {
                  passkey_id: seed.roll_no,
                  device_label: seed.initial_device_label,
                  created_at: "2026-06-01T09:15:00Z",
                  last_used_at: "2026-06-18T09:05:00Z",
                },
              ]
            : [],
      },
      summary,
      subject_breakdown,
      day_wise: dayWise,
    }
  }

  const raw = await request<FacultyStudentAttendanceDetail>(
    `/faculty/students/${encodeURIComponent(normalized)}/attendance`,
  )
  return {
    student: {
      ...raw.student,
      roll_no: Number(raw.student.roll_no),
      class_id: Number(raw.student.class_id),
      lab_batch: raw.student.lab_batch ?? null,
      biometric_enrolled: Boolean(raw.student.biometric_enrolled),
      passkeys: (raw.student.passkeys ?? []).map((pk) => ({
        ...pk,
        device_label: pk.device_label ?? null,
      })),
    },
    summary: {
      attended: Number(raw.summary?.attended ?? 0),
      missed: Number(raw.summary?.missed ?? 0),
      total: Number(raw.summary?.total ?? 0),
      percentage: Number(raw.summary?.percentage ?? 0),
    },
    subject_breakdown: (raw.subject_breakdown ?? []).map((sub) => ({
      ...sub,
      attended: Number(sub.attended ?? 0),
      missed: Number(sub.missed ?? 0),
      total: Number(sub.total ?? 0),
      percentage: Number(sub.percentage ?? 0),
    })),
    day_wise: (raw.day_wise ?? []).map((row) => ({
      ...row,
      session_id: Number(row.session_id),
      assignment_id: Number(row.assignment_id),
      lab_batch: row.lab_batch ?? null,
      session_status: (row.session_status ?? "CLOSED").toUpperCase() as SessionStatus,
      status: (row.status ?? "ABSENT").toUpperCase() as AttendanceStatus,
      ble_verified: row.ble_verified !== undefined ? Boolean(row.ble_verified) : undefined,
      ble_device_name: row.ble_device_name ?? null,
    })),
  }
}
