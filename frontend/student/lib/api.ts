export type AttendanceStatus = "PRESENT" | "ABSENT"
export type SubjectStatus = AttendanceStatus | "PENDING"

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = "ApiError"
    this.status = status
  }
}

export function isAuthError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403)
}

export interface StudentProfile {
  enrollment_no: string
  student_name: string
  roll_no: number
  class_id: number
  branch: string
  section: string
  lab_batch: string | null
}

export interface SubjectItem {
  subject_id: string
  subject_name: string
  teacher_name: string
  room_no: string
  class_day: string
  start_time: string
  end_time: string
  lab_batch: string | null
  attended: number
  total: number
  percentage?: number
  status?: SubjectStatus
}

export interface ActiveSessionItem {
  session_id: string | number
  subject_id: string
  subject_name: string
  teacher_name?: string
  room_no: string
  start_time: string
  end_time: string
  lab_batch: string | null
  status?: string
  already_marked?: boolean
  marked_status?: AttendanceStatus | null
}

export interface HistoryItem {
  session_id: string | number
  subject_id: string
  subject_name: string
  session_date: string
  marked_at: string | null
  status: AttendanceStatus
}

export interface StudentDashboardData {
  student: StudentProfile
  overall_percentage: number
  total_attended: number
  total_classes: number
  total_missed: number
  active_session: ActiveSessionItem | null
  subjects: SubjectItem[]
  history: HistoryItem[]
}

export interface LoginResponse {
  enrollment_no: string
  student_name?: string
  access_token: string
  message?: string
}

export type MarkResponse =
  | { status: 200; message: "Attendance Marked PRESENT"; subject: string; marked_at: string }
  | { status: 409; message: string }
  | { status: 403; message: string }
  | { status: 404; message: string }

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(/\/+$/, "")

function extractErrorDetail(body: unknown): string {
  if (Array.isArray(body) && typeof body[0] === "string") {
    return body[0]
  }
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>
    if (typeof record.detail === "string" && record.detail.trim()) {
      return record.detail.trim()
    }
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message.trim()
    }
  }
  return ""
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export async function login(
  enrollmentNo: string,
  password: string,
  demoMode: boolean
): Promise<LoginResponse> {
  if (demoMode) {
    return {
      enrollment_no: enrollmentNo || demoStudent.enrollment_no,
      student_name: demoStudent.student_name,
      access_token: "demo-student-token",
    }
  }

  const response = await fetch(`${API_BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role: "student", login_id: enrollmentNo, password }),
  })

  const body = await parseJsonSafe(response)
  const detail = extractErrorDetail(body)

  if (!response.ok) {
    throw new ApiError(
      detail || "Unable to sign in. Check your enrollment number and password.",
      response.status
    )
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(
      detail || "Unable to sign in. Check your enrollment number and password.",
      response.status
    )
  }

  const record = body as Partial<LoginResponse>
  if (typeof record.access_token !== "string" || !record.access_token) {
    throw new ApiError(
      detail || "Unable to sign in. Check your enrollment number and password.",
      response.status
    )
  }

  return {
    enrollment_no: record.enrollment_no ?? enrollmentNo,
    student_name: record.student_name,
    access_token: record.access_token,
    message: record.message,
  }
}

export async function verifyToken(
  accessToken: string,
  demoMode: boolean
): Promise<{ enrollment_no: string; role: string }> {
  if (demoMode) {
    return { enrollment_no: demoStudent.enrollment_no, role: "student" }
  }

  const response = await fetch(`${API_BASE}/protected`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  const body = await parseJsonSafe(response)
  if (!response.ok) {
    const detail = extractErrorDetail(body)
    throw new ApiError(detail || "Your session has expired", response.status)
  }

  const payload =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as { enrollment_no?: unknown; role?: unknown })
      : null

  if (
    !payload ||
    payload.role !== "student" ||
    typeof payload.enrollment_no !== "string" ||
    !payload.enrollment_no.trim()
  ) {
    throw new ApiError("Student account required — please sign in with a student ID.", 403)
  }

  return {
    enrollment_no: payload.enrollment_no,
    role: "student",
  }
}

export async function fetchStudentDashboard(
  accessToken: string,
  demoMode: boolean
): Promise<StudentDashboardData> {
  if (demoMode) {
    const totalAttended = demoSubjects.reduce((sum, item) => sum + item.attended, 0)
    const totalClasses = demoSubjects.reduce((sum, item) => sum + item.total, 0)
    const totalMissed = Math.max(totalClasses - totalAttended, 0)
    const overallPercentage =
      totalClasses > 0 ? Math.round((totalAttended / totalClasses) * 100) : 0

    return {
      student: { ...demoStudent },
      overall_percentage: overallPercentage,
      total_attended: totalAttended,
      total_classes: totalClasses,
      total_missed: totalMissed,
      active_session: { ...demoActiveSession },
      subjects: demoSubjects.map((item) => ({
        ...item,
        percentage: item.total > 0 ? Math.round((item.attended / item.total) * 100) : 0,
      })),
      history: demoHistory.map((item) => ({ ...item })),
    }
  }

  const response = await fetch(`${API_BASE}/student/dashboard`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  const body = await parseJsonSafe(response)
  const detail = extractErrorDetail(body)

  if (response.status === 401 || response.status === 403) {
    throw new ApiError(
      detail || "Unauthorized — your session has expired. Please sign in again.",
      response.status
    )
  }

  if (!response.ok || !body || typeof body !== "object") {
    throw new ApiError(detail || "Unable to load student dashboard.", response.status)
  }

  const raw = body as Partial<StudentDashboardData> & {
    profile?: StudentProfile
    overall?: {
      attended?: number
      missed?: number
      total?: number
      percentage?: number
    }
    active_sessions?: (ActiveSessionItem & { session_token?: unknown })[]
  }
  const subjects: SubjectItem[] = Array.isArray(raw.subjects)
    ? raw.subjects.map((item) => {
        const attended = Number(item.attended ?? 0)
        const total = Number(item.total ?? 0)
        const percentage =
          typeof item.percentage === "number"
            ? Math.round(item.percentage)
            : total > 0
              ? Math.round((attended / total) * 100)
              : 0
        const rawStatus = typeof item.status === "string" ? item.status.toUpperCase() : ""
        const status: SubjectStatus | undefined =
          rawStatus === "PRESENT" || rawStatus === "ABSENT" || rawStatus === "PENDING"
            ? rawStatus
            : total === 0
              ? "PENDING"
              : undefined

        return {
          ...item,
          lab_batch: item.lab_batch ?? null,
          attended,
          total,
          percentage,
          status,
        }
      })
    : []

  const history: HistoryItem[] = Array.isArray(raw.history)
    ? raw.history.map((item) => ({
        ...item,
        marked_at:
          typeof item.marked_at === "string" && item.marked_at.trim() && item.marked_at.trim() !== "—"
            ? item.marked_at.trim()
            : null,
      }))
    : []

  const totalAttended =
    typeof raw.overall?.attended === "number"
      ? raw.overall.attended
      : typeof raw.total_attended === "number"
        ? raw.total_attended
        : subjects.reduce((sum, item) => sum + item.attended, 0)
  const totalClasses =
    typeof raw.overall?.total === "number"
      ? raw.overall.total
      : typeof raw.total_classes === "number"
        ? raw.total_classes
        : subjects.reduce((sum, item) => sum + item.total, 0)
  const totalMissed =
    typeof raw.overall?.missed === "number"
      ? raw.overall.missed
      : typeof raw.total_missed === "number"
        ? raw.total_missed
        : Math.max(totalClasses - totalAttended, 0)
  const overallPercentage =
    typeof raw.overall?.percentage === "number"
      ? Math.round(raw.overall.percentage)
      : typeof raw.overall_percentage === "number"
        ? Math.round(raw.overall_percentage)
        : totalClasses > 0
          ? Math.round((totalAttended / totalClasses) * 100)
          : 0

  const rawProfile = raw.profile ?? raw.student
  const rawActiveSession =
    raw.active_session ??
    (Array.isArray(raw.active_sessions) && raw.active_sessions.length > 0
      ? raw.active_sessions[0]
      : null)

  return {
    student: {
      enrollment_no: rawProfile?.enrollment_no ?? "",
      student_name: rawProfile?.student_name ?? "Student",
      roll_no: Number(rawProfile?.roll_no ?? 0),
      class_id: Number(rawProfile?.class_id ?? 0),
      branch: rawProfile?.branch ?? "",
      section: rawProfile?.section ?? "",
      lab_batch: rawProfile?.lab_batch ?? null,
    },
    overall_percentage: overallPercentage,
    total_attended: totalAttended,
    total_classes: totalClasses,
    total_missed: totalMissed,
    active_session: rawActiveSession
      ? {
          session_id: rawActiveSession.session_id,
          subject_id: rawActiveSession.subject_id,
          subject_name: rawActiveSession.subject_name,
          teacher_name: rawActiveSession.teacher_name,
          room_no: rawActiveSession.room_no,
          start_time: rawActiveSession.start_time,
          end_time: rawActiveSession.end_time,
          lab_batch: rawActiveSession.lab_batch ?? null,
          status: rawActiveSession.status,
          already_marked: Boolean(rawActiveSession.already_marked),
          marked_status:
            rawActiveSession.marked_status === "PRESENT" ||
            rawActiveSession.marked_status === "ABSENT"
              ? rawActiveSession.marked_status
              : null,
        }
      : null,
    subjects,
    history,
  }
}

export async function markAttendance(
  sessionToken: string,
  accessToken: string,
  demoMode: boolean
): Promise<MarkResponse> {
  if (demoMode) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    if (sessionToken === "DEMO-SESSION-001") {
      return {
        status: 200,
        message: "Attendance Marked PRESENT",
        subject: "CS101 · Programming Fundamentals",
        marked_at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      }
    }
    if (sessionToken === "ALREADY-MARKED") {
      return { status: 409, message: "Attendance already marked for this session" }
    }
    if (sessionToken === "CLOSED-SESSION") {
      return { status: 403, message: "Session is CLOSED" }
    }
    if (sessionToken === "WRONG-BATCH") {
      return {
        status: 403,
        message: "Class / Lab Batch mismatch — you are not eligible for this session",
      }
    }
    return { status: 404, message: "Invalid or expired session token" }
  }

  const response = await fetch(
    `${API_BASE}/student/attendance/mark?token=${encodeURIComponent(sessionToken)}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  )

  const body = (await parseJsonSafe(response)) as Record<string, unknown> | null
  const detail = extractErrorDetail(body)

  if (response.status === 200) {
    return {
      status: 200,
      message: "Attendance Marked PRESENT",
      subject: typeof body?.subject === "string" && body.subject ? body.subject : "Class Session",
      marked_at: typeof body?.marked_at === "string" ? body.marked_at : "",
    }
  }

  if (response.status === 401) {
    throw new ApiError(
      detail || "Unauthorized — your session has expired. Please sign in again.",
      401
    )
  }

  if (response.status === 409) {
    return {
      status: 409,
      message: detail || "Attendance already marked for this session",
    }
  }

  if (response.status === 403) {
    const lowerDetail = detail.toLowerCase()
    if (lowerDetail.includes("closed")) {
      return { status: 403, message: "Session is CLOSED" }
    }
    if (lowerDetail.includes("mismatch") || lowerDetail.includes("eligible")) {
      return {
        status: 403,
        message: "Class / Lab Batch mismatch — you are not eligible for this session",
      }
    }
    return {
      status: 403,
      message: detail || "You are not allowed to perform this action",
    }
  }

  if (response.status === 404) {
    return {
      status: 404,
      message: detail || "Invalid or expired session token",
    }
  }

  throw new ApiError(
    detail || `Unable to mark attendance (HTTP ${response.status})`,
    response.status
  )
}

// Demo fixtures used when NEXT_PUBLIC_DEMO_MODE / Demo Mode toggle is active.
export const demoStudent: StudentProfile = {
  enrollment_no: "TEST001",
  student_name: "Test Student One",
  roll_no: 9001,
  class_id: 1,
  branch: "CSE",
  section: "A",
  lab_batch: "A1",
}

export const demoActiveSession: ActiveSessionItem = {
  session_id: "01",
  subject_id: "CS101",
  subject_name: "Programming Fundamentals",
  teacher_name: "Dr. Ananya Rao",
  room_no: "101",
  start_time: "09:00 AM",
  end_time: "10:00 AM",
  lab_batch: "A1",
  status: "OPEN",
  already_marked: false,
  marked_status: null,
}

export const demoSubjects: SubjectItem[] = [
  {
    subject_id: "CS101",
    subject_name: "Programming Fundamentals",
    teacher_name: "Dr. Ananya Rao",
    room_no: "101",
    class_day: "Today",
    start_time: "09:00",
    end_time: "10:00",
    lab_batch: "A1",
    attended: 18,
    total: 20,
    status: "PRESENT",
  },
  {
    subject_id: "CS102",
    subject_name: "Database Management Systems",
    teacher_name: "Prof. K. Mehta",
    room_no: "204",
    class_day: "Today",
    start_time: "11:00",
    end_time: "12:00",
    lab_batch: "A1",
    attended: 15,
    total: 18,
    status: "PRESENT",
  },
  {
    subject_id: "MA201",
    subject_name: "Discrete Mathematics",
    teacher_name: "Dr. S. Iyer",
    room_no: "312",
    class_day: "Today",
    start_time: "14:00",
    end_time: "15:00",
    lab_batch: "A1",
    attended: 12,
    total: 17,
    status: "ABSENT",
  },
]

export const demoHistory: HistoryItem[] = [
  {
    session_id: "S-1042",
    subject_id: "CS101",
    subject_name: "Programming Fundamentals",
    session_date: "Today, Dec 1",
    marked_at: "09:04 AM",
    status: "PRESENT",
  },
  {
    session_id: "S-1039",
    subject_id: "CS102",
    subject_name: "Database Management Systems",
    session_date: "Today, Dec 1",
    marked_at: "11:02 AM",
    status: "PRESENT",
  },
  {
    session_id: "S-1034",
    subject_id: "MA201",
    subject_name: "Discrete Mathematics",
    session_date: "Nov 28, 2026",
    marked_at: null,
    status: "ABSENT",
  },
  {
    session_id: "S-1027",
    subject_id: "CS101",
    subject_name: "Programming Fundamentals",
    session_date: "Nov 27, 2026",
    marked_at: "09:01 AM",
    status: "PRESENT",
  },
]
