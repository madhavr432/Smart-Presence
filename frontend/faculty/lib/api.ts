export type AttendanceStatus = "PRESENT" | "ABSENT" | "PENDING"
export type SessionStatus = "OPEN" | "CLOSED"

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
}

export type AttendanceSession = {
  session_id: number
  assignment_id: number
  session_token: string
  session_date: string
  started_at: string
  closed_at: string | null
  status: SessionStatus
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

export const mockStudents: Student[] = Array.from({ length: 30 }, (_, index) => ({
  enrollment_no: `TEST${String(index + 1).padStart(3, "0")}`,
  student_name: ["Aarav Sharma", "Ananya Patel", "Vihaan Reddy", "Diya Iyer", "Arjun Nair", "Myra Kapoor", "Ishaan Gupta", "Saanvi Rao", "Kabir Mehta", "Aadhya Singh"][index % 10],
  roll_no: 9001 + index,
  class_id: 101,
  lab_batch: index < 15 ? "A1" : "A2",
  status: index < 21 ? "PRESENT" : index < 27 ? "PENDING" : "ABSENT",
  marked_at: index < 21 ? `09:${String(12 + (index % 42)).padStart(2, "0")}` : null,
}))

export const mockHistory: SessionRecord[] = [
  { session_id: 2401, assignment_id: 1, subject_id: "CS101", session_token: "DEMO-SESSION-001", session_date: "2026-06-18", started_at: "09:02", closed_at: "09:58", status: "CLOSED", subject_name: "Programming Fundamentals", branch_section: "CSE - A", lab_batch: "A1", present: 24, absent: 6 },
  { session_id: 2398, assignment_id: 2, subject_id: "CS102", session_token: "DEMO-SESSION-002", session_date: "2026-06-17", started_at: "10:16", closed_at: "11:12", status: "CLOSED", subject_name: "Database Management Systems", branch_section: "CSE - B", lab_batch: null, present: 38, absent: 4 },
  { session_id: 2391, assignment_id: 3, subject_id: "CS101", session_token: "DEMO-SESSION-003", session_date: "2026-06-16", started_at: "11:31", closed_at: "12:26", status: "CLOSED", subject_name: "Programming Fundamentals", branch_section: "CSE - B", lab_batch: "B1", present: 25, absent: 3 },
  { session_id: 2384, assignment_id: 4, subject_id: "CS102", session_token: "DEMO-SESSION-004", session_date: "2026-06-15", started_at: "14:04", closed_at: "14:57", status: "CLOSED", subject_name: "Database Management Systems", branch_section: "CSE - A", lab_batch: null, present: 33, absent: 3 },
]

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
}

export async function startSession(assignmentId: number, demoMode = isDemoMode): Promise<StartSessionResult> {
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
    }
  }
  return request<StartSessionResult>(
    `/attendance/session/start?assignment_id=${encodeURIComponent(String(assignmentId))}`,
    { method: "POST" },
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
    return {
      message: "Device fingerprint reset successfully (Demo)",
      enrollment_no: normalized,
      removed_count: 1,
    }
  }
  return request<ResetPasskeyResult>(
    `/faculty/students/${encodeURIComponent(normalized)}/biometric/reset`,
    { method: "POST" },
  )
}
