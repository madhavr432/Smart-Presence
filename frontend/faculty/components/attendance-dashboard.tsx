"use client"

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { QRCodeSVG } from "qrcode.react"
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Bell,
  Bluetooth,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock3,
  Download,
  FileClock,
  Filter,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  LogOut,
  Mail,
  Menu,
  Plus,
  QrCode,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Users,
  Wifi,
  X,
} from "lucide-react"
import type {
  Assignment,
  AttendanceSession,
  AttendanceStatus,
  BleSessionConfig,
  ClassStudentSummary,
  FacultyClassRoster,
  FacultyProfile,
  FacultyStudentAttendanceDetail,
  ResetPasskeyResult,
  SessionRecord,
  SessionStatus,
  Student,
  StudentDayWiseRecord,
} from "@/lib/api"
import {
  ApiError,
  assignments as fallbackAssignments,
  changeFacultyPassword,
  closeSession,
  fetchAssignments,
  fetchClassStudents,
  fetchFacultyProfile,
  fetchFacultyStudentAttendance,
  fetchSessionQr,
  fetchSessionRoster,
  fetchSessions,
  getStudentCount,
  isDemoMode as defaultDemoMode,
  loginFaculty,
  mockFacultyProfile,
  mockHistory,
  mockStudents,
  overrideStudentAttendance,
  resetStudentPasskey,
  setAccessToken,
  startSession,
} from "@/lib/api"

type View = "Overview" | "My Classes & Schedule" | "Live Session" | "Attendance History & Reports"
type RosterFilter = "All" | AttendanceStatus
type BleMode = "off" | "optional" | "strict"

type AssignmentGroup = {
  key: string
  primary: Assignment
  slots: Assignment[]
}

type ClassDirectoryTarget = {
  key: string
  label: string
  classId: number
  assignmentId: number | null
}

type StoredAuth = {
  accessToken: string
  demoMode: boolean
  faculty: FacultyProfile
}

const AUTH_STORAGE_KEY = "smart_presence_faculty_auth"
const HISTORY_PAGE_SIZE = 10
const DEFAULT_LAPTOP_BLE_UUID = "9f3a0001-7b4c-4d2e-9a10-5c8e00101001"

const navItems: { label: View; icon: typeof LayoutDashboard }[] = [
  { label: "Overview", icon: LayoutDashboard },
  { label: "My Classes & Schedule", icon: BookOpen },
  { label: "Live Session", icon: Radio },
  { label: "Attendance History & Reports", icon: FileClock },
]

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return "FP"
  return parts.map((part) => part[0]).slice(0, 2).join("").toUpperCase()
}

function classLabel(item: Assignment) {
  return `${item.branch} - ${item.section}`
}

function parseHistoryDate(date: string): Date {
  return new Date(date.includes("T") ? date : `${date}T12:00:00`)
}

function formatDate(date: string) {
  const parsed = parseHistoryDate(date)
  if (Number.isNaN(parsed.getTime())) return date
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
}

function getSessionTotal(row: SessionRecord): number {
  return row.total_eligible ?? row.present + row.absent + (row.pending ?? 0)
}

const WEEKDAY_OFFSET_MAP: Record<string, number> = {
  mon: 0,
  monday: 0,
  tue: 1,
  tuesday: 1,
  wed: 2,
  wednesday: 2,
  thu: 3,
  thursday: 3,
  fri: 4,
  friday: 4,
  sat: 5,
  saturday: 5,
  sun: 6,
  sunday: 6,
}

function getDayOffset(classDay: string): number {
  const normalized = classDay.trim().toLowerCase()
  return WEEKDAY_OFFSET_MAP[normalized] ?? WEEKDAY_OFFSET_MAP[normalized.slice(0, 3)] ?? 0
}

function getWeekDayNumber(classDay: string, referenceDate = new Date()): number {
  const offset = getDayOffset(classDay)
  const jsDay = referenceDate.getDay()
  const mondayOffset = jsDay === 0 ? -6 : 1 - jsDay
  const target = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate() + mondayOffset + offset,
  )
  return target.getDate()
}

function compareAssignmentsChronologically(a: Assignment, b: Assignment): number {
  return getDayOffset(a.class_day) - getDayOffset(b.class_day) || a.start_time.localeCompare(b.start_time)
}

function assignmentGroupKey(item: Assignment): string {
  return `${item.subject_id}::${item.class_id}::${item.lab_batch ?? "ALL"}`
}

function groupAssignments(items: Assignment[], referenceDate = new Date()): AssignmentGroup[] {
  const buckets = new Map<string, Assignment[]>()
  for (const item of items) {
    const key = assignmentGroupKey(item)
    const list = buckets.get(key)
    if (list) {
      list.push(item)
    } else {
      buckets.set(key, [item])
    }
  }

  const jsDay = referenceDate.getDay()
  const todayOffset = jsDay === 0 ? 6 : jsDay - 1
  const nowMinutes = referenceDate.getHours() * 60 + referenceDate.getMinutes()

  const toMinutes = (hhmm: string) => {
    const [h, m] = hhmm.split(":").map((part) => Number.parseInt(part, 10))
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 0
  }

  return Array.from(buckets.entries()).map(([key, rawSlots]) => {
    const slots = [...rawSlots].sort(compareAssignmentsChronologically)
    const todaySlots = slots.filter((slot) => getDayOffset(slot.class_day) === todayOffset)
    const primary =
      todaySlots.find((slot) => toMinutes(slot.end_time) >= nowMinutes) ?? todaySlots[0] ?? slots[0]
    return { key, primary, slots }
  })
}

function getAcademicYearLabel(referenceDate = new Date()): string {
  const year = referenceDate.getFullYear()
  const startYear = referenceDate.getMonth() >= 5 ? year : year - 1
  const endShort = String((startYear + 1) % 100).padStart(2, "0")
  return `Academic year ${startYear}–${endShort}`
}

function sanitizeCsvCell(cell: string | number | null | undefined): string {
  const value = String(cell ?? "")
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return `"${safe.replaceAll('"', '""')}"`
}

function downloadCsvFile(filename: string, rows: Array<Array<string | number | null | undefined>>) {
  const csv = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(",")).join("\n")
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function getPaginationPages(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1)
  }
  const pages: Array<number | "ellipsis"> = [1]
  const start = Math.max(2, current - 1)
  const end = Math.min(total - 1, current + 1)
  if (start > 2) pages.push("ellipsis")
  for (let page = start; page <= end; page += 1) {
    pages.push(page)
  }
  if (end < total - 1) pages.push("ellipsis")
  pages.push(total)
  return pages
}

function formatShortTime(value: string | null) {
  if (!value) return "—"
  const trimmed = value.trim()
  if (!trimmed) return "—"
  if (/^\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?$/i.test(trimmed)) {
    return trimmed.replace(/^(\d{1,2}:\d{2}):\d{2}(\s*(?:AM|PM))?$/i, "$1$2")
  }
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return trimmed
  return parsed.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
}

function parseSessionTimestamp(startedAt: string, sessionDate?: string): number | null {
  const trimmed = startedAt.trim()
  const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed)
  if (timeMatch) {
    const hours = Number(timeMatch[1])
    const minutes = Number(timeMatch[2])
    const seconds = Number(timeMatch[3] ?? 0)
    if (hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59 && seconds >= 0 && seconds <= 59) {
      const now = new Date()
      let year = now.getFullYear()
      let month = now.getMonth()
      let day = now.getDate()
      if (sessionDate && /^\d{4}-\d{2}-\d{2}$/.test(sessionDate)) {
        const [y, m, d] = sessionDate.split("-").map(Number)
        year = y
        month = m - 1
        day = d
      }
      return new Date(year, month, day, hours, minutes, seconds).getTime()
    }
  }
  const parsed = new Date(trimmed)
  const ms = parsed.getTime()
  return Number.isNaN(ms) ? null : ms
}

type ResetFeedback = { tone: "success" | "info" | "error"; text: string }

function formatPasskeyResetFeedback(result: ResetPasskeyResult): ResetFeedback {
  if (result.removed_count === 0) {
    return {
      tone: "info",
      text: `No bound device passkey was found for ${result.enrollment_no}.`,
    }
  }
  const countLabel = `${result.removed_count} device${result.removed_count === 1 ? "" : "s"} unbound`
  return {
    tone: "success",
    text: `${result.message} (${result.enrollment_no} · ${countLabel})`,
  }
}

function formatPasskeyResetError(err: unknown, enrollmentNo: string): string {
  if (err instanceof ApiError) {
    if (err.status === 403) {
      return err.detail && !err.detail.startsWith("Request failed")
        ? err.detail
        : "Permission denied: you are not authorized to reset this student's bound device."
    }
    if (err.status === 404) {
      return err.detail && !err.detail.startsWith("Request failed")
        ? err.detail
        : `No student or bound device found for enrollment "${enrollmentNo}".`
    }
    return err.detail || "Could not reset student device passkey."
  }
  return err instanceof Error ? err.message : "Could not reset student device passkey."
}

function defaultBeaconName(roomNo?: string | null) {
  const cleaned = (roomNo ?? "").replace(/\s+/g, "")
  return cleaned ? `SmartPresence-${cleaned}` : "SmartPresence-Room101"
}

function StatusPill({ status }: { status: AttendanceStatus | SessionStatus }) {
  const variant =
    status === "PRESENT" || status === "OPEN"
      ? "status-present"
      : status === "PENDING"
        ? "status-pending"
        : "status-absent"

  return (
    <span className={`status-pill ${variant}`}>
      <span className="status-dot" />
      {status}
    </span>
  )
}

function BleVerifiedPill({ deviceName, rssi }: { deviceName?: string | null; rssi?: number | null }) {
  const title = deviceName
    ? `Verified via ${deviceName}${rssi !== null && rssi !== undefined ? ` (${rssi} dBm)` : ""}`
    : "Verified via BLE classroom beacon"
  return (
    <span className="ble-verified-pill" title={title}>
      <Bluetooth size={10} />
      BLE Verified
    </span>
  )
}

function BleBeaconConfigBar({
  bleMode,
  onChangeMode,
  beaconName,
  onChangeBeaconName,
  defaultRoomLabel,
  compact = false,
}: {
  bleMode: BleMode
  onChangeMode: (mode: BleMode) => void
  beaconName: string
  onChangeBeaconName: (value: string) => void
  defaultRoomLabel: string
  compact?: boolean
}) {
  return (
    <div className={`ble-config-bar ${compact ? "is-compact" : ""}`} role="region" aria-label="BLE Classroom Beacon configuration">
      <div className="ble-config-head">
        <div className="ble-config-title">
          <span className="ble-config-icon">
            <Bluetooth size={15} />
          </span>
          <div>
            <strong>BLE Classroom Beacon</strong>
            <span>Proximity check before starting an attendance session</span>
          </div>
        </div>
        <div className="ble-mode-toggle" role="group" aria-label="BLE Proximity Check mode">
          {(
            [
              { id: "off", label: "Off" },
              { id: "optional", label: "Optional (iOS fallback)" },
              { id: "strict", label: "Strict (Require Web Bluetooth)" },
            ] as { id: BleMode; label: string }[]
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              className={`ble-mode-pill ${bleMode === option.id ? "is-active" : ""}`}
              aria-pressed={bleMode === option.id}
              onClick={() => onChangeMode(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {bleMode !== "off" && (
        <div className="ble-config-fields">
          <label className="ble-beacon-input-wrap">
            <span>Beacon Name (optional)</span>
            <input
              type="text"
              value={beaconName}
              onChange={(event) => onChangeBeaconName(event.target.value)}
              placeholder={`Leave blank for laptop BLE (${defaultRoomLabel})`}
              aria-label="BLE Beacon Name"
            />
          </label>
          <span className="ble-mode-hint">
            {bleMode === "strict"
              ? "Run .\\start_ble_beacon.ps1 on this laptop. Students must verify your laptop BLE signal via Chrome."
              : "Run .\\start_ble_beacon.ps1 on this laptop (Android Chrome scans laptop BLE; iOS uses fallback)."}
          </span>
        </div>
      )}
    </div>
  )
}

function AssignmentCard({
  group,
  onStart,
  onViewStudents,
}: {
  group: AssignmentGroup
  onStart: (item: Assignment) => void
  onViewStudents: (item: Assignment) => void
}) {
  const [selectedSlotId, setSelectedSlotId] = useState<number>(group.primary.assignment_id)
  const item = group.slots.find((slot) => slot.assignment_id === selectedSlotId) ?? group.primary

  return (
    <article className="assignment-card">
      <div className="assignment-card-top">
        <span className="subject-code">{item.subject_id}</span>
        <span className="slot-count-badge">
          {group.slots.length} {group.slots.length === 1 ? "slot / wk" : "slots / wk"}
        </span>
      </div>
      <h3>{item.subject_name}</h3>
      <div className="assignment-meta">
        <span className="meta-chip">
          <Users size={14} />
          {classLabel(item)}
        </span>
        <span className="meta-chip">
          <BookOpen size={14} />
          {item.lab_batch ? `Lab Batch ${item.lab_batch}` : "Full Class Lecture"}
        </span>
      </div>
      {group.slots.length > 1 && (
        <div className="slot-chip-list" role="group" aria-label={`Weekly time slots for ${item.subject_name}`}>
          {group.slots.map((slot) => {
            const isSelected = slot.assignment_id === item.assignment_id
            return (
              <button
                key={slot.assignment_id}
                type="button"
                className={`slot-chip ${isSelected ? "is-active" : ""}`}
                aria-pressed={isSelected}
                title={`${slot.class_day} · ${slot.start_time} – ${slot.end_time} (${slot.room_no})`}
                onClick={() => setSelectedSlotId(slot.assignment_id)}
              >
                {slot.class_day.slice(0, 3).toUpperCase()} {slot.start_time}
              </button>
            )
          })}
        </div>
      )}
      <div className="assignment-line">
        <span>
          <Clock3 size={15} />
          {item.start_time} – {item.end_time}
        </span>
        <span>
          <CalendarDays size={15} />
          {item.class_day}
        </span>
      </div>
      <div className="assignment-line">
        <span>
          <span className="room-icon">⌂</span>
          {item.room_no}
        </span>
        <span>
          <Users size={15} />
          {item.enrolled} students
        </span>
      </div>
      <div className="assignment-card-actions">
        <button type="button" className="button-secondary card-secondary-action" onClick={() => onViewStudents(item)}>
          <Users size={15} />
          View Students
        </button>
        <button type="button" className="button-primary card-action" onClick={() => onStart(item)}>
          <Radio size={16} />
          Start Attendance Session
          <ArrowRight size={15} />
        </button>
      </div>
    </article>
  )
}

function AttendanceTable({
  students,
  filter,
  query,
  canOverride = false,
  overridingEnrollmentNo = null,
  onOverride,
  resettingEnrollmentNo = null,
  confirmResetEnrollmentNo = null,
  onRequestResetDevice,
  onConfirmResetDevice,
  onCancelResetDevice,
}: {
  students: Student[]
  filter: RosterFilter
  query: string
  canOverride?: boolean
  overridingEnrollmentNo?: string | null
  onOverride?: (student: Student, nextStatus: AttendanceStatus) => void
  resettingEnrollmentNo?: string | null
  confirmResetEnrollmentNo?: string | null
  onRequestResetDevice?: (student: Student) => void
  onConfirmResetDevice?: (student: Student) => void
  onCancelResetDevice?: () => void
}) {
  const normalizedQuery = query.trim().toLowerCase()
  const visible = students.filter(
    (student) =>
      (filter === "All" || student.status === filter) &&
      `${student.student_name} ${student.enrollment_no} ${student.roll_no}`.toLowerCase().includes(normalizedQuery),
  )
  const hasActions = Boolean(onOverride || onRequestResetDevice)

  return (
    <div className="table-wrap">
      <table className="roster-table">
        <thead>
          <tr>
            <th>ROLL NO.</th>
            <th>STUDENT</th>
            <th>ENROLLMENT NO.</th>
            <th>LAB BATCH</th>
            <th>MARKED AT</th>
            <th>STATUS</th>
            {hasActions && <th>ACTIONS</th>}
          </tr>
        </thead>
        <tbody>
          {visible.map((student) => {
            const isPresent = student.status === "PRESENT"
            const nextStatus: AttendanceStatus = isPresent ? "ABSENT" : "PRESENT"
            const isBusy = overridingEnrollmentNo === student.enrollment_no
            const isResetBusy = resettingEnrollmentNo === student.enrollment_no
            const isConfirmingReset = confirmResetEnrollmentNo === student.enrollment_no
            const anyRowBusy = Boolean(overridingEnrollmentNo) || Boolean(resettingEnrollmentNo)
            return (
              <tr key={student.enrollment_no}>
                <td className="roll-number">{student.roll_no}</td>
                <td>
                  <div className="student-cell">
                    <span className="student-avatar">{initials(student.student_name)}</span>
                    <span className="student-name">{student.student_name}</span>
                  </div>
                </td>
                <td className="mono-text">{student.enrollment_no}</td>
                <td>
                  <span className="batch-label">{student.lab_batch ?? "Full Class"}</span>
                </td>
                <td className="muted-cell">{formatShortTime(student.marked_at)}</td>
                <td>
                  <div className="status-cell-stack">
                    <StatusPill status={student.status} />
                    {student.ble_verified && (
                      <BleVerifiedPill deviceName={student.ble_device_name} rssi={student.ble_rssi} />
                    )}
                  </div>
                </td>
                {hasActions && (
                  <td>
                    <div className="roster-actions">
                      {onOverride && (
                        <button
                          type="button"
                          className={`override-btn ${isPresent ? "mark-absent" : "mark-present"}`}
                          disabled={!canOverride || anyRowBusy}
                          onClick={() => onOverride(student, nextStatus)}
                        >
                          {isBusy ? "Saving..." : isPresent ? "Mark Absent" : "Mark Present"}
                        </button>
                      )}
                      {onRequestResetDevice &&
                        (isConfirmingReset ? (
                          <div className="reset-confirm-group" role="group" aria-label={`Confirm device reset for ${student.student_name}`}>
                            <button
                              type="button"
                              className="reset-device-btn is-confirm"
                              disabled={anyRowBusy}
                              onClick={() => onConfirmResetDevice?.(student)}
                            >
                              {isResetBusy ? "Resetting..." : "Confirm Reset"}
                            </button>
                            <button
                              type="button"
                              className="reset-device-cancel"
                              disabled={anyRowBusy}
                              onClick={() => onCancelResetDevice?.()}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="reset-device-btn"
                            disabled={anyRowBusy}
                            onClick={() => onRequestResetDevice(student)}
                            title={`Reset bound phone passkey for ${student.enrollment_no}`}
                          >
                            {isResetBusy ? "Resetting..." : "Reset Device"}
                          </button>
                        ))}
                    </div>
                  </td>
                )}
              </tr>
            )
          })}
          {visible.length === 0 && (
            <tr>
              <td colSpan={hasActions ? 7 : 6} className="empty-row">
                No students match this filter.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

export function AttendanceDashboard() {
  const [hydrated, setHydrated] = useState(false)
  const [isAuthenticated, setIsAuthenticated] = useState(false)
  const [demoMode, setDemoMode] = useState(defaultDemoMode)
  const [faculty, setFaculty] = useState<FacultyProfile>(mockFacultyProfile)

  const [loginEmail, setLoginEmail] = useState("")
  const [loginPassword, setLoginPassword] = useState("")
  const [loginError, setLoginError] = useState("")
  const [loginPending, setLoginPending] = useState(false)

  const [view, setView] = useState<View>("Overview")
  const [mobileNav, setMobileNav] = useState(false)
  const [workspaceLoading, setWorkspaceLoading] = useState(false)
  const [assignmentsList, setAssignmentsList] = useState<Assignment[]>([])
  const [historyList, setHistoryList] = useState<SessionRecord[]>([])
  const [studentCount, setStudentCount] = useState<number>(0)

  const [session, setSession] = useState<AttendanceSession | null>(null)
  const [selectedAssignment, setSelectedAssignment] = useState<Assignment | null>(null)
  const [qrImageUrl, setQrImageUrl] = useState<string | null>(null)
  const [students, setStudents] = useState<Student[]>([])
  const [filter, setFilter] = useState<RosterFilter>("All")
  const [query, setQuery] = useState("")
  const [topSearch, setTopSearch] = useState("")
  const [historySearch, setHistorySearch] = useState("")
  const [historyPage, setHistoryPage] = useState(1)
  const [projector, setProjector] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [drawer, setDrawer] = useState<SessionRecord | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [toast, setToast] = useState("")
  const [workspaceError, setWorkspaceError] = useState("")
  const [historyFilter, setHistoryFilter] = useState("All sessions")
  const [startingId, setStartingId] = useState<number | null>(null)
  const [closingSession, setClosingSession] = useState(false)
  const [overridingEnrollmentNo, setOverridingEnrollmentNo] = useState<string | null>(null)
  const [resettingEnrollmentNo, setResettingEnrollmentNo] = useState<string | null>(null)
  const [confirmResetEnrollmentNo, setConfirmResetEnrollmentNo] = useState<string | null>(null)
  const [rosterResetFeedback, setRosterResetFeedback] = useState<ResetFeedback | null>(null)
  const [manualResetEnrollmentNo, setManualResetEnrollmentNo] = useState("")
  const [confirmManualReset, setConfirmManualReset] = useState(false)
  const [manualResetPending, setManualResetPending] = useState(false)
  const [manualResetFeedback, setManualResetFeedback] = useState<ResetFeedback | null>(null)
  const [syncingSchedule, setSyncingSchedule] = useState(false)

  // BLE Classroom Beacon configuration state
  const [bleMode, setBleMode] = useState<BleMode>("off")
  const [bleBeaconName, setBleBeaconName] = useState("")
  const [bleBeaconEdited, setBleBeaconEdited] = useState(false)

  // Class Roster & Student Explorer state
  const [selectedClassKey, setSelectedClassKey] = useState<string>("")
  const [classRoster, setClassRoster] = useState<FacultyClassRoster | null>(null)
  const [classRosterLoading, setClassRosterLoading] = useState(false)
  const [classRosterError, setClassRosterError] = useState("")
  const [classStudentSearch, setClassStudentSearch] = useState("")

  // Student Attendance & Account Drawer state
  const [studentDrawerEnrollmentNo, setStudentDrawerEnrollmentNo] = useState<string | null>(null)
  const [studentDetail, setStudentDetail] = useState<FacultyStudentAttendanceDetail | null>(null)
  const [studentDetailLoading, setStudentDetailLoading] = useState(false)
  const [studentDetailError, setStudentDetailError] = useState("")
  const [studentHistoryFilter, setStudentHistoryFilter] = useState<RosterFilter>("All")
  const [studentHistorySearch, setStudentHistorySearch] = useState("")
  const [confirmDrawerDeviceReset, setConfirmDrawerDeviceReset] = useState(false)
  const [drawerResetPending, setDrawerResetPending] = useState(false)
  const [drawerResetFeedback, setDrawerResetFeedback] = useState<ResetFeedback | null>(null)
  const [drawerOverridingSessionId, setDrawerOverridingSessionId] = useState<number | null>(null)

  // Profile dropdown & Change Password modal state
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [changePasswordOpen, setChangePasswordOpen] = useState(false)
  const [currentPassword, setCurrentPassword] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [changePasswordPending, setChangePasswordPending] = useState(false)
  const [changePasswordFeedback, setChangePasswordFeedback] = useState<ResetFeedback | null>(null)

  const qrContainerRef = useRef<HTMLDivElement | null>(null)
  const rosterSearchRef = useRef<HTMLInputElement | null>(null)
  const classRosterRef = useRef<HTMLElement | null>(null)
  const sessionRef = useRef<AttendanceSession | null>(null)
  const profileMenuRef = useRef<HTMLDivElement | null>(null)
  const studentDrawerTargetRef = useRef<string | null>(null)
  const overridingRef = useRef(false)

  useEffect(() => {
    overridingRef.current = overridingEnrollmentNo !== null
  }, [overridingEnrollmentNo])

  const currentYear = new Date().getFullYear()
  const academicYearLabel = getAcademicYearLabel()
  const today = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date())

  const persistAuth = useCallback((auth: StoredAuth | null) => {
    try {
      if (!auth) {
        window.sessionStorage.removeItem(AUTH_STORAGE_KEY)
      } else {
        window.sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(auth))
      }
    } catch {
      // Ignore storage errors in restricted environments
    }
  }, [])

  const signOut = useCallback(
    (message?: string) => {
      setAccessToken(null)
      persistAuth(null)
      setIsAuthenticated(false)
      setWorkspaceLoading(false)
      setSession(null)
      setSelectedAssignment(null)
      setAssignmentsList([])
      setHistoryList([])
      setStudentCount(0)
      setStudents([])
      setQrImageUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return null
      })
      setMobileNav(false)
      setConfirmClose(false)
      setClosingSession(false)
      setDrawer(null)
      setWorkspaceError("")
      overridingRef.current = false
      setOverridingEnrollmentNo(null)
      setResettingEnrollmentNo(null)
      setConfirmResetEnrollmentNo(null)
      setRosterResetFeedback(null)
      setManualResetEnrollmentNo("")
      setConfirmManualReset(false)
      setManualResetPending(false)
      setManualResetFeedback(null)
      setSyncingSchedule(false)
      setBleMode("off")
      setBleBeaconName("")
      setBleBeaconEdited(false)
      setSelectedClassKey("")
      setClassRoster(null)
      setClassRosterLoading(false)
      setClassRosterError("")
      setClassStudentSearch("")
      setStudentDrawerEnrollmentNo(null)
      studentDrawerTargetRef.current = null
      setStudentDetail(null)
      setStudentDetailLoading(false)
      setStudentDetailError("")
      setStudentHistoryFilter("All")
      setStudentHistorySearch("")
      setConfirmDrawerDeviceReset(false)
      setDrawerResetPending(false)
      setDrawerResetFeedback(null)
      setDrawerOverridingSessionId(null)
      setProfileMenuOpen(false)
      setChangePasswordOpen(false)
      setCurrentPassword("")
      setNewPassword("")
      setConfirmPassword("")
      setChangePasswordPending(false)
      setChangePasswordFeedback(null)
      setTopSearch("")
      setHistorySearch("")
      setHistoryPage(1)
      setView("Overview")
      if (message) setToast(message)
    },
    [persistAuth],
  )

  const loadWorkspace = useCallback(
    async (mode: boolean, fallbackProfile?: FacultyProfile): Promise<boolean> => {
      if (mode) {
        setWorkspaceError("")
        setFaculty(mockFacultyProfile)
        setAssignmentsList(fallbackAssignments)
        setHistoryList(mockHistory)
        setStudentCount(136)
        setStudents((prev) => (prev.length > 0 ? prev : []))
        return true
      }

      const [profileRes, assignmentsRes, sessionsRes, countRes] = await Promise.allSettled([
        fetchFacultyProfile(false),
        fetchAssignments(false),
        fetchSessions(false),
        getStudentCount(false),
      ])

      const unauthorized = [profileRes, assignmentsRes, sessionsRes, countRes].some(
        (res) => res.status === "rejected" && res.reason instanceof ApiError && res.reason.status === 401,
      )
      if (unauthorized) {
        signOut("Session expired. Please sign in again.")
        return false
      }

      const rejected = [
        { label: "profile", res: profileRes },
        { label: "assignments", res: assignmentsRes },
        { label: "sessions", res: sessionsRes },
        { label: "student count", res: countRes },
      ].filter((entry): entry is { label: string; res: PromiseRejectedResult } => entry.res.status === "rejected")

      let loadErrorMessage = ""
      if (rejected.length > 0) {
        const firstReason = rejected[0].res.reason
        const detail = firstReason instanceof Error ? firstReason.message : "Unexpected API error"
        loadErrorMessage = `Failed to load ${rejected.map((item) => item.label).join(", ")}: ${detail}`
      }

      const resolvedFaculty = profileRes.status === "fulfilled" ? profileRes.value : fallbackProfile
      if (profileRes.status === "fulfilled") {
        setFaculty(profileRes.value)
        if (fallbackProfile) {
          const token = window.sessionStorage.getItem(AUTH_STORAGE_KEY)
          if (token) {
            try {
              const parsed = JSON.parse(token) as StoredAuth
              persistAuth({ ...parsed, faculty: profileRes.value })
            } catch {
              // ignore
            }
          }
        }
      } else if (fallbackProfile) {
        setFaculty(fallbackProfile)
      }

      const nextAssignments = assignmentsRes.status === "fulfilled" ? assignmentsRes.value : []
      setAssignmentsList(nextAssignments)

      const nextSessions = sessionsRes.status === "fulfilled" ? sessionsRes.value : []
      setHistoryList(nextSessions)

      if (countRes.status === "fulfilled") {
        setStudentCount(countRes.value.count)
      } else {
        setStudentCount(0)
      }

      if (sessionsRes.status === "fulfilled") {
        const openSession = nextSessions.find((row) => row.status === "OPEN")
        if (openSession) {
          const restoredSession: AttendanceSession = {
            session_id: openSession.session_id,
            assignment_id: openSession.assignment_id,
            session_token: openSession.session_token,
            session_date: openSession.session_date,
            started_at: openSession.started_at,
            closed_at: openSession.closed_at,
            status: openSession.status,
            ble_required: openSession.ble_required,
            ble_strict: openSession.ble_strict,
            ble_beacon_name: openSession.ble_beacon_name,
            ble_service_uuid: openSession.ble_service_uuid,
          }
          const matchedAssignment = nextAssignments.find((item) => item.assignment_id === openSession.assignment_id) ?? null
          const [branch = "", section = ""] = (openSession.branch_section ?? "").split(" - ")
          const fallbackAssignment: Assignment = {
            assignment_id: openSession.assignment_id,
            faculty_id: resolvedFaculty?.faculty_id ?? 0,
            subject_id: openSession.subject_id ?? "",
            subject_name: openSession.subject_name,
            class_id: 0,
            branch: branch || "Class",
            section: section || "",
            lab_batch: openSession.lab_batch,
            class_day: "",
            start_time: openSession.started_at,
            end_time: "",
            room_no: "",
            enrolled: getSessionTotal(openSession),
          }
          setSelectedAssignment(matchedAssignment ?? fallbackAssignment)
          setSession(restoredSession)

          try {
            const roster = await fetchSessionRoster(openSession.session_token, false)
            setStudents(roster)
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) {
              signOut("Session expired. Please sign in again.")
              return false
            }
            const rosterError = err instanceof Error ? err.message : "Could not load active session roster"
            loadErrorMessage = loadErrorMessage ? `${loadErrorMessage} · ${rosterError}` : rosterError
            setStudents([])
          }
        } else if (sessionRef.current?.status !== "CLOSED") {
          setSession(null)
          setSelectedAssignment(null)
          setStudents([])
        }
      }

      setWorkspaceError(loadErrorMessage)
      if (loadErrorMessage) {
        setToast(loadErrorMessage)
        return false
      }
      return true
    },
    [persistAuth, signOut],
  )

  useEffect(() => {
    let cancelled = false
    let hasStoredAuth = false
    try {
      const raw = window.sessionStorage.getItem(AUTH_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as StoredAuth
        if (parsed && parsed.accessToken) {
          hasStoredAuth = true
          setAccessToken(parsed.accessToken)
          setDemoMode(Boolean(parsed.demoMode))
          setFaculty(parsed.faculty ?? mockFacultyProfile)
          setIsAuthenticated(true)
          setWorkspaceLoading(true)
          void loadWorkspace(Boolean(parsed.demoMode), parsed.faculty)
            .catch(() => {
              if (!cancelled) setToast("Loaded partial workspace data")
            })
            .finally(() => {
              if (!cancelled) setWorkspaceLoading(false)
            })
        }
      }
    } catch {
      // Ignore corrupt sessionStorage
    } finally {
      if (!cancelled) {
        setHydrated(true)
        if (!hasStoredAuth) setWorkspaceLoading(false)
      }
    }

    return () => {
      cancelled = true
    }
  }, [loadWorkspace])

  useEffect(() => {
    if (!session || session.status !== "OPEN") {
      setElapsed(0)
      return
    }
    const startMs = parseSessionTimestamp(session.started_at, session.session_date)
    if (startMs === null) {
      setElapsed(0)
      return
    }
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startMs) / 1000)))
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [session])

  useEffect(() => {
    sessionRef.current = session
  }, [session])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (view === "Live Session" && rosterSearchRef.current) {
          event.preventDefault()
          rosterSearchRef.current.focus()
          rosterSearchRef.current.select()
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [view])

  useEffect(() => {
    if (!toast) return
    const timeout = window.setTimeout(() => setToast(""), 3200)
    return () => window.clearTimeout(timeout)
  }, [toast])

  useEffect(() => {
    if (!profileMenuOpen) return
    const handlePointerDown = (event: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target as Node)) {
        setProfileMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setProfileMenuOpen(false)
      }
    }
    document.addEventListener("mousedown", handlePointerDown)
    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("mousedown", handlePointerDown)
      document.removeEventListener("keydown", handleKeyDown)
    }
  }, [profileMenuOpen])

  // Fetch backend QR image when in live mode with an active session
  useEffect(() => {
    if (!isAuthenticated || demoMode || !session || session.status !== "OPEN") {
      setQrImageUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return null
      })
      return
    }

    let cancelled = false
    let objectUrl: string | null = null

    fetchSessionQr(session.session_token, false)
      .then((url) => {
        if (cancelled) {
          if (url) URL.revokeObjectURL(url)
          return
        }
        objectUrl = url
        setQrImageUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev)
          return url
        })
      })
      .catch((err) => {
        if (cancelled) return
        setQrImageUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev)
          return null
        })
        if (err instanceof ApiError && err.status === 401) {
          signOut("Session expired. Please sign in again.")
        }
      })

    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [demoMode, isAuthenticated, session?.session_token, session?.status, signOut])

  // Poll live attendance roster every 4 seconds while session is OPEN in live mode
  useEffect(() => {
    if (!isAuthenticated || demoMode || !session || session.status !== "OPEN") return

    let cancelled = false
    const pollRoster = async () => {
      if (overridingRef.current) return
      try {
        const latest = await fetchSessionRoster(session.session_token, false)
        if (!cancelled && !overridingRef.current) setStudents(latest)
      } catch (err) {
        if (!cancelled && err instanceof ApiError && err.status === 401) {
          signOut("Session expired. Please sign in again.")
        }
      }
    }

    void pollRoster()
    const interval = window.setInterval(() => {
      void pollRoster()
    }, 4000)

    return () => {
      cancelled = true
      window.clearInterval(interval)
    }
  }, [demoMode, isAuthenticated, session?.session_token, session?.status, signOut])

  const presentCount = students.filter((student) => student.status === "PRESENT").length
  const pendingCount = students.filter((student) => student.status === "PENDING").length
  const absentCount = students.filter((student) => student.status === "ABSENT").length
  const totalStudents = students.length
  const presentPercent = totalStudents > 0 ? Math.round((presentCount / totalStudents) * 100) : 0
  const elapsedLabel = `${String(Math.floor(elapsed / 3600)).padStart(2, "0")}:${String(Math.floor((elapsed % 3600) / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`

  const filteredAssignments = useMemo(() => {
    const q = topSearch.trim().toLowerCase()
    const matching = q
      ? assignmentsList.filter((item) =>
          `${item.subject_id} ${item.subject_name} ${item.branch} ${item.section} ${item.room_no}`.toLowerCase().includes(q),
        )
      : assignmentsList
    return [...matching].sort(compareAssignmentsChronologically)
  }, [assignmentsList, topSearch])

  const groupedAssignments = useMemo(() => groupAssignments(assignmentsList), [assignmentsList])
  const groupedFilteredAssignments = useMemo(() => groupAssignments(filteredAssignments), [filteredAssignments])

  const visibleHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase()
    const weekCutoff = Date.now() - 7 * 86400000
    return historyList.filter((row) => {
      const parsedDate = parseHistoryDate(row.session_date)
      const matchesTime =
        historyFilter === "All sessions" ||
        (historyFilter === "This week" && !Number.isNaN(parsedDate.getTime()) && parsedDate.getTime() >= weekCutoff)
      const matchesSearch =
        !q || `${row.subject_name} ${row.branch_section} ${row.session_id}`.toLowerCase().includes(q)
      return matchesTime && matchesSearch
    })
  }, [historyFilter, historyList, historySearch])

  const totalHistoryPages = Math.max(1, Math.ceil(visibleHistory.length / HISTORY_PAGE_SIZE))
  const currentHistoryPage = Math.min(historyPage, totalHistoryPages)
  const historyStartIndex = (currentHistoryPage - 1) * HISTORY_PAGE_SIZE
  const paginatedHistory = useMemo(
    () => visibleHistory.slice(historyStartIndex, historyStartIndex + HISTORY_PAGE_SIZE),
    [historyStartIndex, visibleHistory],
  )
  const historyPages = useMemo(
    () => getPaginationPages(currentHistoryPage, totalHistoryPages),
    [currentHistoryPage, totalHistoryPages],
  )

  const averageAttendance = useMemo(() => {
    const closedSessions = historyList.filter((row) => row.status === "CLOSED")
    if (closedSessions.length === 0) return demoMode ? 87 : 0
    const totals = closedSessions.reduce(
      (acc, row) => {
        acc.present += row.present
        acc.total += getSessionTotal(row)
        return acc
      },
      { present: 0, total: 0 },
    )
    return totals.total > 0 ? Math.round((totals.present / totals.total) * 100) : demoMode ? 87 : 0
  }, [demoMode, historyList])

  const primaryAssignment =
    session?.status === "CLOSED"
      ? (groupedAssignments[0]?.primary ?? assignmentsList[0] ?? null)
      : (selectedAssignment ?? groupedAssignments[0]?.primary ?? assignmentsList[0] ?? null)

  const classDirectoryOptions = useMemo<ClassDirectoryTarget[]>(() => {
    const seenClasses = new Set<number>()
    const options: ClassDirectoryTarget[] = []
    for (const item of assignmentsList) {
      if (!seenClasses.has(item.class_id)) {
        seenClasses.add(item.class_id)
        options.push({
          key: `class-${item.class_id}`,
          label: `${classLabel(item)} · All`,
          classId: item.class_id,
          assignmentId: null,
        })
      }
    }
    for (const group of groupedAssignments) {
      const item = group.primary
      options.push({
        key: `group-${group.key}`,
        label: `${item.subject_id} · ${classLabel(item)}${item.lab_batch ? ` (${item.lab_batch})` : " (Full Class)"}`,
        classId: item.class_id,
        assignmentId: item.assignment_id,
      })
    }
    return options
  }, [assignmentsList, groupedAssignments])

  const activeClassTarget = useMemo<ClassDirectoryTarget | null>(() => {
    if (classDirectoryOptions.length === 0) return null
    return classDirectoryOptions.find((opt) => opt.key === selectedClassKey) ?? classDirectoryOptions[0]
  }, [classDirectoryOptions, selectedClassKey])

  const loadClassDirectory = useCallback(
    async (target: ClassDirectoryTarget | null, mode: boolean) => {
      if (!target) {
        setClassRoster(null)
        setClassRosterError("")
        return
      }
      setClassRosterLoading(true)
      setClassRosterError("")
      try {
        const roster = await fetchClassStudents(target.classId, target.assignmentId, mode)
        setClassRoster(roster)
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          signOut("Session expired. Please sign in again.")
          return
        }
        setClassRosterError(err instanceof Error ? err.message : "Could not load class student roster.")
      } finally {
        setClassRosterLoading(false)
      }
    },
    [signOut],
  )

  useEffect(() => {
    if (!isAuthenticated || !activeClassTarget) return
    void loadClassDirectory(activeClassTarget, demoMode)
  }, [activeClassTarget, demoMode, isAuthenticated, loadClassDirectory])

  function handleBleBeaconNameChange(val: string) {
    setBleBeaconName(val)
    setBleBeaconEdited(val.length > 0)
  }

  const filteredClassStudents = useMemo<ClassStudentSummary[]>(() => {
    const list = classRoster?.students ?? []
    const q = classStudentSearch.trim().toLowerCase()
    if (!q) return list
    return list.filter((student) =>
      `${student.student_name} ${student.enrollment_no} ${student.roll_no} ${student.lab_batch ?? ""}`
        .toLowerCase()
        .includes(q),
    )
  }, [classRoster, classStudentSearch])

  const filteredStudentDayWise = useMemo<StudentDayWiseRecord[]>(() => {
    const list = studentDetail?.day_wise ?? []
    const q = studentHistorySearch.trim().toLowerCase()
    return list.filter((row) => {
      const matchesStatus = studentHistoryFilter === "All" || row.status === studentHistoryFilter
      const matchesQuery =
        !q ||
        `${row.subject_id} ${row.subject_name} ${row.session_date} ${row.room_no} ${row.lab_batch ?? ""}`
          .toLowerCase()
          .includes(q)
      return matchesStatus && matchesQuery
    })
  }, [studentDetail, studentHistoryFilter, studentHistorySearch])

  function buildBleConfigForAssignment(_item: Assignment): BleSessionConfig {
    if (bleMode === "off") {
      return {
        ble_required: false,
        ble_strict: false,
        ble_beacon_name: null,
        ble_service_uuid: null,
      }
    }
    const resolvedBeacon = bleBeaconEdited && bleBeaconName.trim() ? bleBeaconName.trim() : null
    return {
      ble_required: true,
      ble_strict: bleMode === "strict",
      ble_beacon_name: resolvedBeacon,
      ble_service_uuid: DEFAULT_LAPTOP_BLE_UUID,
    }
  }

  async function openStudentDrawer(enrollmentNo: string) {
    const normalized = enrollmentNo.trim()
    studentDrawerTargetRef.current = normalized
    setStudentDrawerEnrollmentNo(normalized)
    setStudentDetail(null)
    setStudentDetailLoading(true)
    setStudentDetailError("")
    setStudentHistoryFilter("All")
    setStudentHistorySearch("")
    setConfirmDrawerDeviceReset(false)
    setDrawerResetFeedback(null)
    try {
      const detail = await fetchFacultyStudentAttendance(normalized, demoMode)
      if (studentDrawerTargetRef.current !== normalized) return
      setStudentDetail(detail)
    } catch (err) {
      if (studentDrawerTargetRef.current !== normalized) return
      if (err instanceof ApiError && err.status === 401) {
        signOut("Session expired. Please sign in again.")
        return
      }
      setStudentDetailError(err instanceof Error ? err.message : "Could not load student attendance profile.")
    } finally {
      if (studentDrawerTargetRef.current === normalized) {
        setStudentDetailLoading(false)
      }
    }
  }

  async function refreshStudentDrawer(enrollmentNo: string) {
    const normalized = enrollmentNo.trim()
    try {
      const detail = await fetchFacultyStudentAttendance(normalized, demoMode)
      if (studentDrawerTargetRef.current !== normalized) return
      setStudentDetail(detail)
      setStudentDetailError("")
    } catch (err) {
      if (studentDrawerTargetRef.current !== normalized) return
      if (err instanceof ApiError && err.status === 401) {
        signOut("Session expired. Please sign in again.")
        return
      }
      setStudentDetailError(err instanceof Error ? err.message : "Could not refresh student attendance profile.")
    }
  }

  function handleViewStudentsFromCard(item: Assignment) {
    const nextKey = `group-${assignmentGroupKey(item)}`
    setSelectedClassKey(nextKey)
    setClassStudentSearch("")
    setView("My Classes & Schedule")
    setMobileNav(false)
    window.setTimeout(() => {
      classRosterRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
    }, 60)
  }

  async function handleLoginSubmit(event: FormEvent) {
    event.preventDefault()
    setLoginError("")
    if (!loginEmail.trim() || !loginPassword) {
      setLoginError("Please enter your faculty email and password.")
      return
    }

    setLoginPending(true)
    try {
      const result = await loginFaculty(loginEmail, loginPassword, false)
      const fallbackProfile: FacultyProfile = {
        faculty_id: result.faculty_id || 1,
        faculty_name: loginEmail.split("@")[0] || "Faculty Member",
        email: loginEmail.trim(),
      }
      setDemoMode(false)
      setFaculty(fallbackProfile)
      persistAuth({ accessToken: result.access_token, demoMode: false, faculty: fallbackProfile })
      setWorkspaceLoading(true)
      setIsAuthenticated(true)
      try {
        await loadWorkspace(false, fallbackProfile)
      } finally {
        setWorkspaceLoading(false)
      }
      setToast("Signed in to live faculty portal")
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Could not sign in. Check your credentials.")
    } finally {
      setLoginPending(false)
    }
  }

  async function handleEnterDemoMode() {
    setLoginError("")
    setLoginPending(true)
    setSession(null)
    setSelectedAssignment(null)
    setStudents([])
    setQrImageUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev)
      return null
    })
    setDrawer(null)
    setStudentDrawerEnrollmentNo(null)
    studentDrawerTargetRef.current = null
    setStudentDetail(null)
    setSelectedClassKey("")
    setClassRoster(null)
    setConfirmClose(false)
    setClosingSession(false)
    setWorkspaceError("")
    overridingRef.current = false
    setOverridingEnrollmentNo(null)
    setResettingEnrollmentNo(null)
    setConfirmResetEnrollmentNo(null)
    setRosterResetFeedback(null)
    setManualResetEnrollmentNo("")
    setManualResetPending(false)
    setManualResetFeedback(null)
    setHistoryPage(1)
    try {
      const result = await loginFaculty(mockFacultyProfile.email, "", true)
      setDemoMode(true)
      setFaculty(mockFacultyProfile)
      persistAuth({ accessToken: result.access_token, demoMode: true, faculty: mockFacultyProfile })
      setWorkspaceLoading(true)
      setIsAuthenticated(true)
      try {
        await loadWorkspace(true, mockFacultyProfile)
      } finally {
        setWorkspaceLoading(false)
      }
      setToast("Entered Demo Mode")
    } finally {
      setLoginPending(false)
    }
  }

  function toggleModeFromTopbar() {
    if (demoMode) {
      signOut("Switched to Live API mode. Please sign in with your faculty credentials.")
      setDemoMode(false)
    } else {
      if (session?.status === "OPEN") {
        const confirmed = window.confirm(
          "An attendance session is still OPEN on the server. Switch to Demo Mode anyway?",
        )
        if (!confirmed) return
      }
      void handleEnterDemoMode()
    }
  }

  function openChangePasswordModal() {
    setProfileMenuOpen(false)
    setMobileNav(false)
    setCurrentPassword("")
    setNewPassword("")
    setConfirmPassword("")
    setChangePasswordFeedback(null)
    setChangePasswordOpen(true)
  }

  async function handleChangePasswordSubmit(event: FormEvent) {
    event.preventDefault()
    if (changePasswordPending) return

    if (!currentPassword) {
      setChangePasswordFeedback({ tone: "error", text: "Please enter your current password." })
      return
    }
    if (newPassword.length < 8) {
      setChangePasswordFeedback({ tone: "error", text: "New password must be at least 8 characters." })
      return
    }
    if (newPassword !== confirmPassword) {
      setChangePasswordFeedback({ tone: "error", text: "New password and confirmation do not match." })
      return
    }

    setChangePasswordPending(true)
    setChangePasswordFeedback(null)
    try {
      const result = await changeFacultyPassword(currentPassword, newPassword, demoMode)
      if (result.access_token) {
        setAccessToken(result.access_token)
        persistAuth({ accessToken: result.access_token, demoMode, faculty })
      }
      setCurrentPassword("")
      setNewPassword("")
      setConfirmPassword("")
      setChangePasswordFeedback({ tone: "success", text: result.message })
      setToast(result.message)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        const errorText = (err.detail || err.message).toLowerCase()
        if (!errorText.includes("current password")) {
          signOut("Session expired. Please sign in again.")
          return
        }
      }
      setChangePasswordFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "Could not update password. Please try again.",
      })
    } finally {
      setChangePasswordPending(false)
    }
  }

  async function beginSession(item: Assignment) {
    if (startingId !== null) return
    if (session?.status === "OPEN") {
      setToast("An attendance session is already open. Close it before starting a new one.")
      setView("Live Session")
      setMobileNav(false)
      return
    }

    const bleConfig = buildBleConfigForAssignment(item)
    setStartingId(item.assignment_id)
    try {
      const result = await startSession(item.assignment_id, demoMode, bleConfig)
      const started = new Date()
      const localDate = `${started.getFullYear()}-${String(started.getMonth() + 1).padStart(2, "0")}-${String(started.getDate()).padStart(2, "0")}`
      const token = result.session_key
      const nextSession: AttendanceSession = {
        session_id: result.session_id ?? Math.floor(Date.now() / 1000),
        assignment_id: result.assignment_id ?? item.assignment_id,
        session_token: token,
        session_date: result.session_date ?? localDate,
        started_at: result.started_at ?? started.toISOString(),
        closed_at: null,
        status: result.status ?? "OPEN",
        ble_required: result.ble_required ?? bleConfig.ble_required,
        ble_strict: result.ble_strict ?? bleConfig.ble_strict,
        ble_beacon_name: result.ble_beacon_name ?? bleConfig.ble_beacon_name,
        ble_service_uuid: result.ble_service_uuid ?? bleConfig.ble_service_uuid,
      }
      setSelectedAssignment(item)
      setSession(nextSession)
      setFilter("All")

      if (demoMode) {
        setStudents(
          mockStudents.map((student, index) => ({
            ...student,
            status: index < 21 ? "PRESENT" : "PENDING",
            marked_at: index < 21 ? `09:${String(12 + (index % 42)).padStart(2, "0")}` : null,
            ble_verified: index < 18 && bleConfig.ble_required,
            ble_device_name: index < 18 && bleConfig.ble_required ? bleConfig.ble_beacon_name : null,
          })),
        )
      } else {
        setStudents([])
        void fetchSessions(false)
          .then((updated) => setHistoryList(updated))
          .catch(() => {
            // Ignore transient history refresh failure
          })
      }

      setElapsed(0)
      setView("Live Session")
      setMobileNav(false)
      setToast("Attendance session started")
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        signOut("Session expired. Please sign in again.")
      } else if (err instanceof ApiError && err.status === 409) {
        setToast(err.detail || "An attendance session is already open. Close it before starting a new one.")
        if (!demoMode) {
          void loadWorkspace(false, faculty).then(() => {
            setView("Live Session")
            setMobileNav(false)
          })
        } else {
          setView("Live Session")
          setMobileNav(false)
        }
      } else {
        setToast(err instanceof Error ? err.message : "Could not start session. Check API configuration.")
      }
    } finally {
      setStartingId(null)
    }
  }

  async function endSession() {
    if (!session || closingSession || session.status !== "OPEN") return
    setClosingSession(true)
    try {
      await closeSession(session.session_token, demoMode)
      const closedTime = new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })

      if (demoMode) {
        setStudents((current) =>
          current.map((student) =>
            student.status === "PENDING" ? { ...student, status: "ABSENT", marked_at: closedTime } : student,
          ),
        )
      } else {
        try {
          const latestRoster = await fetchSessionRoster(session.session_token, false)
          setStudents(latestRoster)
        } catch (rosterErr) {
          if (rosterErr instanceof ApiError && rosterErr.status === 401) {
            signOut("Session expired. Please sign in again.")
            return
          }
          setStudents((current) =>
            current.map((student) =>
              student.status === "PENDING" ? { ...student, status: "ABSENT", marked_at: closedTime } : student,
            ),
          )
        }
        try {
          const updatedSessions = await fetchSessions(false)
          setHistoryList(updatedSessions)
        } catch (historyErr) {
          if (historyErr instanceof ApiError && historyErr.status === 401) {
            signOut("Session expired. Please sign in again.")
            return
          }
        }
      }

      const closedSession: AttendanceSession = { ...session, status: "CLOSED", closed_at: closedTime }
      setSession(closedSession)
      if (demoMode && selectedAssignment) {
        const finalPresent = students.filter((s) => s.status === "PRESENT").length
        const finalAbsent = students.length - finalPresent
        setHistoryList((prev) => [
          {
            ...closedSession,
            subject_id: selectedAssignment.subject_id,
            subject_name: selectedAssignment.subject_name,
            branch_section: classLabel(selectedAssignment),
            lab_batch: selectedAssignment.lab_batch,
            started_at: formatShortTime(closedSession.started_at),
            present: finalPresent,
            absent: finalAbsent,
            total_eligible: students.length,
          },
          ...prev,
        ])
      }
      setConfirmClose(false)
      setToast("Session closed. Remaining students marked absent.")
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        signOut("Session expired. Please sign in again.")
      } else {
        setToast(err instanceof Error ? err.message : "Could not close session. Try again.")
      }
    } finally {
      setClosingSession(false)
    }
  }

  function downloadQrPng() {
    if (!session || session.status !== "OPEN") {
      setToast("Start an attendance session to download its QR code.")
      return
    }

    const filename = `smart-presence-qr-session-${session.session_id}.png`

    if (qrImageUrl) {
      const link = document.createElement("a")
      link.href = qrImageUrl
      link.download = filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      setToast("QR code PNG downloaded")
      return
    }

    const svg = qrContainerRef.current?.querySelector("svg")
    if (!svg) {
      setToast("QR code is not ready yet")
      return
    }

    const serializer = new XMLSerializer()
    const svgString = serializer.serializeToString(svg)
    const svgBlob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" })
    const svgUrl = URL.createObjectURL(svgBlob)
    const img = new Image()

    img.onload = () => {
      const baseWidth = svg.viewBox?.baseVal?.width || svg.clientWidth || 210
      const baseHeight = svg.viewBox?.baseVal?.height || svg.clientHeight || 210
      const scale = 4
      const canvas = document.createElement("canvas")
      canvas.width = baseWidth * scale
      canvas.height = baseHeight * scale
      const ctx = canvas.getContext("2d")
      if (!ctx) {
        URL.revokeObjectURL(svgUrl)
        setToast("Could not export QR PNG")
        return
      }
      ctx.fillStyle = "#ffffff"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      canvas.toBlob((pngBlob) => {
        URL.revokeObjectURL(svgUrl)
        if (!pngBlob) {
          setToast("Could not export QR PNG")
          return
        }
        const pngUrl = URL.createObjectURL(pngBlob)
        const link = document.createElement("a")
        link.href = pngUrl
        link.download = filename
        document.body.appendChild(link)
        link.click()
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(pngUrl), 1000)
        setToast("QR code PNG downloaded")
      }, "image/png")
    }

    img.onerror = () => {
      URL.revokeObjectURL(svgUrl)
      setToast("Could not render QR PNG")
    }

    img.src = svgUrl
  }

  async function handleOverrideStudent(student: Student, nextStatus: AttendanceStatus) {
    if (!session || overridingEnrollmentNo || overridingRef.current) return
    overridingRef.current = true
    setOverridingEnrollmentNo(student.enrollment_no)
    try {
      const result = await overrideStudentAttendance(session.session_token, student.enrollment_no, nextStatus, demoMode)
      const resolvedStatus = result.status ?? nextStatus
      const resolvedMarkedAt =
        result.marked_at !== undefined
          ? result.marked_at
          : new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })

      const updatedRoster = students.map((item) =>
        item.enrollment_no === student.enrollment_no
          ? { ...item, status: resolvedStatus, marked_at: resolvedMarkedAt }
          : item,
      )
      setStudents(updatedRoster)

      const nextPresent = updatedRoster.filter((item) => item.status === "PRESENT").length
      const nextAbsent = updatedRoster.filter((item) => item.status === "ABSENT").length
      const nextPending = updatedRoster.filter((item) => item.status === "PENDING").length

      setHistoryList((prev) =>
        prev.map((row) =>
          row.session_token === session.session_token
            ? {
                ...row,
                present: nextPresent,
                absent: nextAbsent,
                pending: nextPending,
                total_eligible: updatedRoster.length,
              }
            : row,
        ),
      )

      setDrawer((prev) =>
        prev && prev.session_token === session.session_token
          ? {
              ...prev,
              present: nextPresent,
              absent: nextAbsent,
              pending: nextPending,
              total_eligible: updatedRoster.length,
            }
          : prev,
      )

      if (activeClassTarget) {
        void loadClassDirectory(activeClassTarget, demoMode)
      }
      if (studentDrawerEnrollmentNo?.toUpperCase() === student.enrollment_no.toUpperCase()) {
        void refreshStudentDrawer(studentDrawerEnrollmentNo)
      }

      setToast(`${student.student_name} marked ${resolvedStatus.toLowerCase()}`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        signOut("Session expired. Please sign in again.")
      } else {
        setToast(err instanceof Error ? err.message : "Could not update student attendance.")
      }
    } finally {
      overridingRef.current = false
      setOverridingEnrollmentNo(null)
    }
  }

  async function handleConfirmResetStudentDevice(student: Student) {
    if (resettingEnrollmentNo) return
    setConfirmResetEnrollmentNo(null)
    setResettingEnrollmentNo(student.enrollment_no)
    setRosterResetFeedback(null)
    try {
      const result = await resetStudentPasskey(student.enrollment_no, demoMode)
      const feedback = formatPasskeyResetFeedback(result)
      setRosterResetFeedback(feedback)
      if (activeClassTarget) {
        void loadClassDirectory(activeClassTarget, demoMode)
      }
      if (studentDrawerEnrollmentNo?.toUpperCase() === student.enrollment_no.toUpperCase()) {
        void refreshStudentDrawer(studentDrawerEnrollmentNo)
      }
      setToast(feedback.text)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        signOut("Session expired. Please sign in again.")
        return
      }
      const errorText = formatPasskeyResetError(err, student.enrollment_no)
      setRosterResetFeedback({ tone: "error", text: errorText })
      setToast(errorText)
    } finally {
      setResettingEnrollmentNo(null)
    }
  }

  async function handleManualPasskeyReset(event: FormEvent) {
    event.preventDefault()
    if (manualResetPending) return
    const normalized = manualResetEnrollmentNo.trim()
    if (!normalized) {
      setConfirmManualReset(false)
      const validationMsg = "Enter a student enrollment number first."
      setManualResetFeedback({ tone: "error", text: validationMsg })
      setToast(validationMsg)
      return
    }
    if (!confirmManualReset) {
      setManualResetFeedback(null)
      setConfirmManualReset(true)
      return
    }
    setConfirmManualReset(false)
    setManualResetPending(true)
    setManualResetFeedback(null)
    try {
      const result = await resetStudentPasskey(normalized, demoMode)
      const feedback = formatPasskeyResetFeedback(result)
      if (result.removed_count > 0) {
        setManualResetEnrollmentNo("")
      }
      setManualResetFeedback(feedback)
      if (activeClassTarget) {
        void loadClassDirectory(activeClassTarget, demoMode)
      }
      if (studentDrawerEnrollmentNo?.toUpperCase() === normalized.toUpperCase()) {
        void refreshStudentDrawer(studentDrawerEnrollmentNo)
      }
      setToast(feedback.text)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        signOut("Session expired. Please sign in again.")
        return
      }
      const errorText = formatPasskeyResetError(err, normalized)
      setManualResetFeedback({ tone: "error", text: errorText })
      setToast(errorText)
    } finally {
      setManualResetPending(false)
    }
  }

  async function handleDrawerDeviceReset() {
    if (!studentDetail || drawerResetPending || !studentDetail.student.biometric_enrolled) return
    if (!confirmDrawerDeviceReset) {
      setDrawerResetFeedback(null)
      setConfirmDrawerDeviceReset(true)
      return
    }
    setConfirmDrawerDeviceReset(false)
    setDrawerResetPending(true)
    setDrawerResetFeedback(null)
    const enrollmentNo = studentDetail.student.enrollment_no
    try {
      const result = await resetStudentPasskey(enrollmentNo, demoMode)
      const feedback = formatPasskeyResetFeedback(result)
      setDrawerResetFeedback(feedback)
      await Promise.all([
        refreshStudentDrawer(enrollmentNo),
        activeClassTarget ? loadClassDirectory(activeClassTarget, demoMode) : Promise.resolve(),
      ])
      setToast(feedback.text)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        signOut("Session expired. Please sign in again.")
        return
      }
      const errorText = formatPasskeyResetError(err, enrollmentNo)
      setDrawerResetFeedback({ tone: "error", text: errorText })
      setToast(errorText)
    } finally {
      setDrawerResetPending(false)
    }
  }

  async function handleDrawerDayWiseOverride(row: StudentDayWiseRecord, nextStatus: AttendanceStatus) {
    if (!studentDetail || drawerOverridingSessionId !== null) return
    const enrollmentNo = studentDetail.student.enrollment_no
    setDrawerOverridingSessionId(row.session_id)
    try {
      const result = await overrideStudentAttendance(row.session_token, enrollmentNo, nextStatus, demoMode)
      const resolvedStatus = result.status ?? nextStatus
      await Promise.all([
        refreshStudentDrawer(enrollmentNo),
        activeClassTarget ? loadClassDirectory(activeClassTarget, demoMode) : Promise.resolve(),
      ])
      if (!demoMode) {
        void fetchSessions(false)
          .then((updated) => setHistoryList(updated))
          .catch(() => {
            // Ignore transient refresh error
          })
      }
      if (session?.session_token === row.session_token) {
        setStudents((prev) =>
          prev.map((item) =>
            item.enrollment_no.toUpperCase() === enrollmentNo.toUpperCase()
              ? { ...item, status: resolvedStatus, marked_at: result.marked_at ?? item.marked_at }
              : item,
          ),
        )
      }
      setToast(`${studentDetail.student.student_name} marked ${resolvedStatus.toLowerCase()} for ${formatDate(row.session_date)}`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        signOut("Session expired. Please sign in again.")
        return
      }
      setToast(err instanceof Error ? err.message : "Could not update student attendance.")
    } finally {
      setDrawerOverridingSessionId(null)
    }
  }

  function exportStudentCsv(detail: FacultyStudentAttendanceDetail) {
    const { student, summary, subject_breakdown, day_wise } = detail
    const rows: string[][] = [
      ["Student Attendance Report", ""],
      ["Student Name", student.student_name],
      ["Enrollment No.", student.enrollment_no],
      ["Roll No.", String(student.roll_no)],
      ["Class", `${student.branch} - ${student.section}`],
      ["Lab Batch", student.lab_batch ?? "Full Class"],
      ["Device Passkey", student.biometric_enrolled ? "Bound" : "Not enrolled"],
      ["Attended", String(summary.attended)],
      ["Missed", String(summary.missed)],
      ["Total Sessions", String(summary.total)],
      ["Overall Attendance %", `${summary.percentage}%`],
      [],
      ["Subject Breakdown", "Attended", "Missed", "Total", "Attendance %"],
      ...subject_breakdown.map((sub) => [
        `${sub.subject_id} · ${sub.subject_name}`,
        String(sub.attended),
        String(sub.missed),
        String(sub.total),
        `${sub.percentage}%`,
      ]),
      [],
      ["Date", "Subject Code", "Subject Name", "Room", "Lab Batch", "Session Time", "BLE Verified", "BLE Device", "Status", "Marked At"],
      ...day_wise.map((row) => [
        row.session_date,
        row.subject_id,
        row.subject_name,
        row.room_no,
        row.lab_batch ?? "Full class",
        `${formatShortTime(row.started_at)} - ${formatShortTime(row.closed_at)}`,
        row.ble_verified ? "Yes" : "No",
        row.ble_device_name ?? "",
        row.status,
        formatShortTime(row.marked_at),
      ]),
    ]
    downloadCsvFile(`student-${student.enrollment_no}-attendance.csv`, rows)
    setToast(`Exported attendance CSV for ${student.enrollment_no}`)
  }

  function exportLiveRosterCsv() {
    if (!session || students.length === 0) {
      setToast("No live roster students to export.")
      return
    }
    const rows: string[][] = [
      [
        "Roll No.",
        "Enrollment No.",
        "Student Name",
        "Lab Batch",
        "Status",
        "Marked At",
        "BLE Verified",
        "BLE Device",
        "BLE RSSI (dBm)",
      ],
      ...students.map((student) => [
        String(student.roll_no),
        student.enrollment_no,
        student.student_name,
        student.lab_batch ?? "Full class",
        student.status,
        formatShortTime(student.marked_at),
        student.ble_verified ? "Yes" : "No",
        student.ble_device_name ?? "",
        student.ble_rssi !== null && student.ble_rssi !== undefined ? String(student.ble_rssi) : "",
      ]),
    ]
    downloadCsvFile(`live-roster-session-${session.session_id}.csv`, rows)
    setToast(`Exported live roster CSV (${students.length} students)`)
  }

  async function handleSyncSchedule() {
    if (syncingSchedule) return
    setSyncingSchedule(true)
    try {
      const ok = await loadWorkspace(demoMode, faculty)
      if (ok) {
        setToast("Schedule synced just now")
      }
    } finally {
      setSyncingSchedule(false)
    }
  }

  function exportCsv() {
    const rows = [
      ["session_date", "subject_name", "branch_section", "lab_batch", "started_at", "closed_at", "present", "absent", "status"],
      ...visibleHistory.map((row) => [
        row.session_date,
        row.subject_name,
        row.branch_section,
        row.lab_batch ?? "Full class",
        row.started_at,
        row.closed_at ?? "",
        String(row.present),
        String(row.absent),
        row.status,
      ]),
    ]
    downloadCsvFile("smart-presence-attendance-history.csv", rows)
    setToast("Attendance history exported")
  }

  async function exportSessionReport(record: SessionRecord) {
    let roster: Student[] = []
    if (session?.session_token === record.session_token && students.length > 0) {
      roster = students
    } else if (!demoMode) {
      try {
        roster = await fetchSessionRoster(record.session_token, false)
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          signOut("Session expired. Please sign in again.")
          return
        }
        roster = []
      }
    }

    const total = getSessionTotal(record)
    const pct = total > 0 ? Math.round((record.present / total) * 100) : 0
    const rows: string[][] = [
      ["Session Summary", ""],
      ["Session ID", String(record.session_id)],
      ["Date", record.session_date],
      ["Subject", record.subject_name],
      ["Class", record.branch_section],
      ["Batch", record.lab_batch ?? "Full class"],
      ["Started At", formatShortTime(record.started_at)],
      ["Closed At", formatShortTime(record.closed_at)],
      ["Status", record.status],
      ["Present", String(record.present)],
      ["Absent", String(record.absent)],
      ["Total Eligible", String(total)],
      ["Attendance %", `${pct}%`],
    ]

    if (roster.length > 0) {
      rows.push([])
      rows.push(["Roll No.", "Enrollment No.", "Student Name", "Lab Batch", "Status", "Marked At", "BLE Verified"])
      for (const student of roster) {
        rows.push([
          String(student.roll_no),
          student.enrollment_no,
          student.student_name,
          student.lab_batch ?? "Full class",
          student.status,
          formatShortTime(student.marked_at),
          student.ble_verified ? "Verified" : "—",
        ])
      }
    }

    downloadCsvFile(`session-${record.session_id}.csv`, rows)
    setToast(`Exported session report #${record.session_id}`)
  }

  function navigate(next: View) {
    setView(next)
    setMobileNav(false)
  }

  if (!hydrated || workspaceLoading) {
    return (
      <div className="auth-gate">
        <div className="auth-card auth-loading">
          <div className="auth-brand">
            <span className="brand-mark">
              <Radio size={19} strokeWidth={2.4} />
            </span>
            <div>
              <strong>Smart Presence</strong>
              <small>FACULTY PORTAL</small>
            </div>
          </div>
          <p className="auth-subtitle">
            {workspaceLoading ? "Restoring faculty workspace and active sessions…" : "Loading faculty workspace…"}
          </p>
        </div>
      </div>
    )
  }

  if (!isAuthenticated) {
    return (
      <div className="auth-gate">
        <section className="auth-card" aria-label="Faculty Sign In">
          <div className="auth-header">
            <div className="auth-brand">
              <span className="brand-mark">
                <Radio size={19} strokeWidth={2.4} />
              </span>
              <div>
                <strong>Smart Presence</strong>
                <small>FACULTY PORTAL</small>
              </div>
            </div>
            <span className="auth-badge">{demoMode ? "DEMO READY" : "LIVE API"}</span>
          </div>

          <h1>Faculty sign in</h1>
          <p className="auth-subtitle">
            Authenticate with your institutional faculty email to manage live QR sessions and attendance rosters.
          </p>

          {loginError && (
            <div className="auth-error" role="alert">
              {loginError}
            </div>
          )}

          <form className="auth-form" onSubmit={handleLoginSubmit}>
            <label className="auth-field">
              <span>Faculty email</span>
              <div className="auth-input-wrap">
                <Mail size={16} />
                <input
                  type="email"
                  autoComplete="email"
                  placeholder="faculty1@example.com"
                  value={loginEmail}
                  onChange={(event) => setLoginEmail(event.target.value)}
                  disabled={loginPending}
                />
              </div>
            </label>

            <label className="auth-field">
              <span>Password</span>
              <div className="auth-input-wrap">
                <Lock size={16} />
                <input
                  type="password"
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={loginPassword}
                  onChange={(event) => setLoginPassword(event.target.value)}
                  disabled={loginPending}
                />
              </div>
            </label>

            <button type="submit" className="button-primary auth-submit" disabled={loginPending}>
              {loginPending ? "Signing in…" : "Sign in to Faculty Portal"}
              <ArrowRight size={15} />
            </button>
          </form>

          <div className="auth-divider">
            <span>or explore without backend</span>
          </div>

          <button type="button" className="button-secondary auth-demo-btn" onClick={handleEnterDemoMode} disabled={loginPending}>
            <Sparkles size={15} />
            Enter Demo Mode
          </button>
        </section>
      </div>
    )
  }

  const facultyCode = `FAC-${String(faculty.faculty_id || 1).padStart(3, "0")}`
  const facultyInitials = initials(faculty.faculty_name)

  return (
    <div className="dashboard-shell">
      <aside className={`sidebar ${mobileNav ? "mobile-open" : ""}`} aria-label="Primary sidebar">
        <div className="brand-row">
          <div className="brand-mark">
            <Radio size={19} strokeWidth={2.4} />
          </div>
          <div className="brand-copy">
            <span>
              smart<span className="brand-presence">presence</span>
            </span>
            <small>FACULTY PORTAL</small>
          </div>
          <button className="icon-button mobile-drawer-close" onClick={() => setMobileNav(false)} aria-label="Close navigation">
            <X size={18} />
          </button>
        </div>

        <div className="workspace-label">WORKSPACE</div>
        <nav className="sidebar-nav" aria-label="Main navigation">
          {navItems.map(({ label, icon: Icon }) => (
            <button
              key={label}
              title={label}
              onClick={() => navigate(label)}
              className={`nav-item ${view === label ? "nav-active" : ""}`}
            >
              <Icon size={18} />
              <span>{label}</span>
              {label === "Live Session" && session?.status === "OPEN" && <i className="nav-live-dot" />}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="help-card">
            <div className="help-icon">
              <LifeBuoy size={17} />
            </div>
            <strong>Need a hand?</strong>
            <span>Visit our faculty help center for guides and support.</span>
            <button onClick={() => setToast("Help center is coming soon")}>
              Visit help center <ArrowRight size={13} />
            </button>
          </div>
          <button className="sidebar-footer" onClick={openChangePasswordModal}>
            <KeyRound size={17} />
            Change password
          </button>
          <button className="sidebar-footer" onClick={toggleModeFromTopbar}>
            <Settings2 size={17} />
            {demoMode ? "Switch to Live API" : "Switch to Demo Mode"}
          </button>
          <button className="sidebar-footer signout-btn" onClick={() => signOut("Signed out")}>
            <LogOut size={17} />
            Sign out
          </button>
        </div>

        <div className="sidebar-profile">
          <div className="profile-avatar">{facultyInitials}</div>
          <div className="profile-text">
            <strong>{faculty.faculty_name}</strong>
            <span>Faculty · {facultyCode}</span>
          </div>
          <button className="icon-button profile-menu" onClick={() => signOut("Signed out")} aria-label="Sign out" title="Sign out">
            <LogOut size={15} />
          </button>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-button mobile-menu" onClick={() => setMobileNav(!mobileNav)} aria-label="Open navigation">
              <Menu size={19} />
            </button>
            <span className="topbar-brand">
              <span className="brand-mark">
                <Radio size={17} />
              </span>
              <strong>Smart Presence</strong>
            </span>
            <span className="breadcrumb-muted">Faculty portal</span>
            <ChevronRight size={14} className="breadcrumb-chevron" />
            <span className="breadcrumb-current">{view}</span>
          </div>

          <div className="topbar-right">
            <label className="top-search">
              <Search size={16} />
              <input
                value={topSearch}
                onChange={(event) => setTopSearch(event.target.value)}
                placeholder="Search classes or subjects..."
                aria-label="Search classes or subjects"
              />
            </label>
            <button
              type="button"
              className={`demo-indicator ${demoMode ? "is-demo" : "is-live"}`}
              onClick={toggleModeFromTopbar}
              title={demoMode ? "Click to switch to Live API" : "Click to switch to Demo Mode"}
            >
              <span />
              {demoMode ? "Demo mode" : "Live API"}
            </button>
            <button className="icon-button notification-button" aria-label="Notifications" onClick={() => setToast("All systems synced")}>
              <Bell size={18} />
              <i />
            </button>
            <div className="profile-dropdown-wrap" ref={profileMenuRef}>
              <button
                type="button"
                className="top-profile"
                aria-haspopup="menu"
                aria-expanded={profileMenuOpen}
                onClick={() => setProfileMenuOpen((prev) => !prev)}
              >
                <div className="profile-avatar small">{facultyInitials}</div>
                <div className="top-profile-copy">
                  <strong>{faculty.faculty_name}</strong>
                  <span>{faculty.email}</span>
                </div>
                <ChevronDown size={15} className={`top-profile-chevron ${profileMenuOpen ? "is-open" : ""}`} />
              </button>
              {profileMenuOpen && (
                <div className="profile-dropdown-menu" role="menu" aria-label="Faculty account menu">
                  <div className="profile-dropdown-header">
                    <strong>{faculty.faculty_name}</strong>
                    <span>{faculty.email}</span>
                  </div>
                  <button type="button" className="profile-dropdown-item" role="menuitem" onClick={openChangePasswordModal}>
                    <KeyRound size={14} />
                    <span>Change Password</span>
                  </button>
                  <button
                    type="button"
                    className="profile-dropdown-item is-danger"
                    role="menuitem"
                    onClick={() => {
                      setProfileMenuOpen(false)
                      signOut("Signed out")
                    }}
                  >
                    <LogOut size={14} />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
            <button className="icon-button top-signout" onClick={() => signOut("Signed out")} aria-label="Sign out" title="Sign out">
              <LogOut size={16} />
            </button>
            {primaryAssignment && (
              <button
                className="button-primary quick-session"
                onClick={() => beginSession(primaryAssignment)}
                disabled={startingId !== null}
              >
                <Plus size={16} />
                <span>Start Quick Session</span>
              </button>
            )}
          </div>
        </header>

        <main className="page-content">
          {workspaceError && (
            <div className="workspace-error-banner" role="alert">
              <div className="workspace-error-copy">
                <AlertCircle size={17} />
                <span>{workspaceError}</span>
              </div>
              <div className="workspace-error-actions">
                <button
                  type="button"
                  className="button-secondary workspace-retry-btn"
                  onClick={() => void loadWorkspace(demoMode, faculty)}
                >
                  Retry
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Dismiss error"
                  onClick={() => setWorkspaceError("")}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
          )}
          {view === "Overview" && (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">
                    <span className="eyebrow-dot" />
                    FACULTY PORTAL
                  </div>
                  <h1>Welcome, {faculty.faculty_name}</h1>
                  <p>Here&apos;s your teaching schedule and attendance at a glance.</p>
                </div>
                <div className="date-display">
                  <CalendarDays size={17} />
                  <span>{today}</span>
                </div>
              </div>

              {primaryAssignment ? (
                <section className="overview-hero" aria-label="Active or next class">
                  <div className="hero-copy">
                    <div className="hero-status">
                      <span className="status-dot" />
                      {session?.status === "OPEN" ? "SESSION OPEN" : "READY TO START"}
                    </div>
                    <p className="hero-kicker">{session?.status === "OPEN" ? "ACTIVE CLASS" : "NEXT ON YOUR SCHEDULE"}</p>
                    <h2>
                      {primaryAssignment.subject_id} · {primaryAssignment.subject_name}
                    </h2>
                    <p className="hero-details">
                      {primaryAssignment.room_no} · {classLabel(primaryAssignment)}
                      {primaryAssignment.lab_batch ? ` · Lab Batch ${primaryAssignment.lab_batch}` : ""}
                    </p>
                    <div className="hero-time">
                      <Clock3 size={15} />
                      {primaryAssignment.class_day} · {primaryAssignment.start_time} – {primaryAssignment.end_time}
                    </div>
                    {session?.status !== "OPEN" && (
                      <BleBeaconConfigBar
                        bleMode={bleMode}
                        onChangeMode={setBleMode}
                        beaconName={bleBeaconName}
                        onChangeBeaconName={handleBleBeaconNameChange}
                        defaultRoomLabel={defaultBeaconName(primaryAssignment.room_no)}
                        compact
                      />
                    )}
                    <button
                      className="button-primary hero-action"
                      disabled={startingId !== null}
                      onClick={() => (session?.status === "OPEN" ? navigate("Live Session") : beginSession(primaryAssignment))}
                    >
                      {session?.status === "OPEN" ? "Open live session" : "Start attendance session"}
                      <ArrowRight size={16} />
                    </button>
                  </div>

                  <div className="hero-pass">
                    <div className="hero-qr" ref={view === "Overview" ? qrContainerRef : undefined}>
                      {session?.status === "OPEN" ? (
                        qrImageUrl ? (
                          <img src={qrImageUrl} alt="Session QR code" className="qr-image" />
                        ) : (
                          <QRCodeSVG
                            value={session.session_token}
                            size={116}
                            level="H"
                            includeMargin
                            fgColor="#18181b"
                            bgColor="#ffffff"
                          />
                        )
                      ) : demoMode ? (
                        <QRCodeSVG
                          value="DEMO-SESSION-001"
                          size={116}
                          level="H"
                          includeMargin
                          fgColor="#18181b"
                          bgColor="#ffffff"
                        />
                      ) : (
                        <div className="hero-qr-placeholder" aria-label="No active QR code">
                          <QrCode size={32} />
                          <span>No Active QR</span>
                        </div>
                      )}
                    </div>
                    <strong>
                      {session?.status === "OPEN"
                        ? "QR Attendance Active"
                        : demoMode
                          ? "Your next session"
                          : "No active session"}
                    </strong>
                    <span className="hero-started">
                      {session?.status === "OPEN"
                        ? `Started ${formatShortTime(session.started_at)}`
                        : `Starts at ${primaryAssignment.start_time}`}
                    </span>
                    {session?.status === "OPEN" ? (
                      <>
                        <span className="hero-token">Session #{session.session_id} · Active</span>
                        <div className="hero-pass-actions">
                          <button
                            type="button"
                            className="hero-projector"
                            onClick={() => {
                              setProjector(true)
                              navigate("Live Session")
                            }}
                          >
                            Projector Mode
                          </button>
                          <button type="button" className="hero-projector" onClick={downloadQrPng}>
                            <Download size={12} />
                            Download QR
                          </button>
                        </div>
                        <button className="button-danger hero-close" onClick={() => setConfirmClose(true)}>
                          Close Session
                        </button>
                      </>
                    ) : (
                      <>
                        <span className={`hero-token ${demoMode ? "" : "hero-token-empty"}`}>
                          {demoMode ? "Ready for demo session" : "Start session to generate QR"}
                        </span>
                        <button
                          type="button"
                          className="hero-projector"
                          disabled={startingId !== null}
                          onClick={() => void beginSession(primaryAssignment)}
                        >
                          Start for Projector
                        </button>
                      </>
                    )}
                  </div>
                </section>
              ) : (
                <section className="no-session-card">
                  <div className="no-session-icon">
                    <BookOpen size={23} />
                  </div>
                  <h2>No teaching assignments loaded</h2>
                  <p>
                    {demoMode
                      ? "No assignments available."
                      : "Your backend has not returned any teaching assignments yet, or /faculty/assignments is unavailable."}
                  </p>
                </section>
              )}

              <section className="stats-grid" aria-label="Attendance summary">
                <article className="stat-card">
                  <div className="stat-top">
                    <span>Active sessions</span>
                    <span className="stat-icon active-icon">
                      <Radio size={17} />
                    </span>
                  </div>
                  <div className="stat-value">{session?.status === "OPEN" ? "01" : "00"}</div>
                  <div className="stat-note">
                    <span className="stat-live-dot" />
                    {session?.status === "OPEN" ? "1 session in progress" : "No sessions running"}
                  </div>
                </article>
                <article className="stat-card">
                  <div className="stat-top">
                    <span>Assigned classes</span>
                    <span className="stat-icon schedule-icon">
                      <CalendarDays size={17} />
                    </span>
                  </div>
                  <div className="stat-value">{String(groupedAssignments.length).padStart(2, "0")}</div>
                  <div className="stat-note">
                    <span className="note-accent">{assignmentsList.length} weekly slots</span>
                    <span> · across sections</span>
                  </div>
                </article>
                <article className="stat-card">
                  <div className="stat-top">
                    <span>Enrolled students</span>
                    <span className="stat-icon students-icon">
                      <Users size={17} />
                    </span>
                  </div>
                  <div className="stat-value">{studentCount}</div>
                  <div className="stat-note">Across Smart Presence</div>
                </article>
                <article className="stat-card">
                  <div className="stat-top">
                    <span>Average attendance</span>
                    <span className="stat-icon attendance-icon">
                      <BarChart3 size={17} />
                    </span>
                  </div>
                  <div className="stat-value">
                    {averageAttendance}
                    <span className="stat-percent">%</span>
                  </div>
                  <div className="stat-note">
                    <span className="trend-up">
                      <ArrowRight size={13} /> {historyList.length} sessions
                    </span>
                    <span> recorded</span>
                  </div>
                </article>
              </section>

              <section className="section-block teaching-section">
                <div className="section-heading">
                  <div>
                    <div className="section-title-row">
                      <h2>01. Teaching Assignments</h2>
                      <span className="count-chip">{String(groupedFilteredAssignments.length).padStart(2, "0")}</span>
                    </div>
                    <p>Grouped by subject, section &amp; batch — select a slot to start</p>
                  </div>
                  <button className="text-button" onClick={() => navigate("My Classes & Schedule")}>
                    View full schedule
                    <ArrowRight size={15} />
                  </button>
                </div>
                <div className="assignment-grid">
                  {groupedFilteredAssignments.slice(0, 2).map((group) => (
                    <AssignmentCard
                      key={group.key}
                      group={group}
                      onStart={beginSession}
                      onViewStudents={handleViewStudentsFromCard}
                    />
                  ))}
                  {groupedFilteredAssignments.length === 0 && <p className="empty-inline">No assignments match your search.</p>}
                </div>
              </section>

              <section className="section-block schedule-section">
                <div className="section-heading">
                  <div>
                    <div className="section-title-row">
                      <h2>Upcoming this week</h2>
                      <span className="mini-calendar-label">
                        <CalendarDays size={13} /> WEEKLY SCHEDULE
                      </span>
                    </div>
                    <p>Your next classes across all sections</p>
                  </div>
                </div>
                <div className="schedule-strip">
                  {filteredAssignments.map((item) => (
                    <div className="schedule-row" key={`schedule-${item.assignment_id}`}>
                      <div className="schedule-date">
                        <span>{item.class_day.slice(0, 3).toUpperCase()}</span>
                        <strong>{getWeekDayNumber(item.class_day)}</strong>
                      </div>
                      <div className="schedule-time">
                        {item.start_time}
                        <span>{item.end_time}</span>
                      </div>
                      <div className="schedule-subject">
                        <strong>{item.subject_name}</strong>
                        <span>
                          {item.subject_id} <i /> {classLabel(item)} <i /> {item.lab_batch ? `Lab ${item.lab_batch}` : "Lecture"}
                        </span>
                      </div>
                      <div className="schedule-room">{item.room_no}</div>
                      <button className="schedule-arrow" aria-label={`Start ${item.subject_name}`} onClick={() => beginSession(item)}>
                        <ArrowRight size={16} />
                      </button>
                    </div>
                  ))}
                  {filteredAssignments.length === 0 && <div className="empty-row">No scheduled classes found.</div>}
                </div>
              </section>
            </>
          )}

          {view === "My Classes & Schedule" && (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">
                    <span className="eyebrow-dot" />
                    YOUR TEACHING LOAD
                  </div>
                  <h1>My classes &amp; schedule</h1>
                  <p>Manage your teaching assignments and start taking attendance.</p>
                </div>
                <div className="date-display">
                  <CalendarDays size={17} />
                  {academicYearLabel}
                </div>
              </div>

              <section className="section-block class-list-section">
                <div className="section-heading">
                  <div>
                    <div className="section-title-row">
                      <h2>All teaching assignments</h2>
                      <span className="count-chip">{String(groupedFilteredAssignments.length).padStart(2, "0")}</span>
                    </div>
                    <p>Grouped by subject, section &amp; batch — pick a time slot on the card before starting</p>
                  </div>
                  <button
                    type="button"
                    className="text-button"
                    disabled={syncingSchedule}
                    onClick={() => void handleSyncSchedule()}
                  >
                    {syncingSchedule ? "Syncing..." : "Sync schedule"} <ArrowRight size={15} />
                  </button>
                </div>

                <BleBeaconConfigBar
                  bleMode={bleMode}
                  onChangeMode={setBleMode}
                  beaconName={bleBeaconName}
                  onChangeBeaconName={handleBleBeaconNameChange}
                  defaultRoomLabel={defaultBeaconName(primaryAssignment?.room_no)}
                />

                <div className="assignment-grid all-assignments">
                  {groupedFilteredAssignments.map((group) => (
                    <AssignmentCard
                      key={group.key}
                      group={group}
                      onStart={beginSession}
                      onViewStudents={handleViewStudentsFromCard}
                    />
                  ))}
                  {groupedFilteredAssignments.length === 0 && <p className="empty-inline">No assignments available.</p>}
                </div>
              </section>

              <section
                id="class-roster-section"
                ref={classRosterRef}
                className="section-block class-roster-section"
                aria-label="Class Roster & Student Profiles"
              >
                <div className="section-heading">
                  <div>
                    <div className="section-title-row">
                      <h2>02. Class Roster &amp; Student Profiles</h2>
                      <span className="count-chip">{String(filteredClassStudents.length).padStart(2, "0")}</span>
                    </div>
                    <p>
                      Click any student to inspect day-wise attendance, subject breakdown, override status, or reset bound devices.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="button-secondary class-roster-refresh"
                    disabled={classRosterLoading || !activeClassTarget}
                    onClick={() => void loadClassDirectory(activeClassTarget, demoMode)}
                  >
                    <RefreshCw size={13} />
                    {classRosterLoading ? "Loading..." : "Refresh"}
                  </button>
                </div>

                {classDirectoryOptions.length > 0 && (
                  <div className="class-selector-bar">
                    <div className="class-selector-pills" role="tablist" aria-label="Select class or assignment">
                      {classDirectoryOptions.map((option) => {
                        const isSelected = activeClassTarget?.key === option.key
                        return (
                          <button
                            key={option.key}
                            type="button"
                            role="tab"
                            aria-selected={isSelected}
                            className={`class-pill ${isSelected ? "is-active" : ""}`}
                            onClick={() => setSelectedClassKey(option.key)}
                          >
                            {option.label}
                          </button>
                        )
                      })}
                    </div>
                    <label className="class-roster-search">
                      <Search size={14} />
                      <input
                        type="text"
                        value={classStudentSearch}
                        onChange={(event) => setClassStudentSearch(event.target.value)}
                        placeholder="Search student name, roll, or enrollment..."
                        aria-label="Search class students"
                      />
                    </label>
                  </div>
                )}

                {classRosterError && (
                  <div className="inline-feedback is-error" role="alert">
                    <AlertCircle size={15} />
                    <span>{classRosterError}</span>
                    <button
                      type="button"
                      className="button-secondary workspace-retry-btn"
                      onClick={() => void loadClassDirectory(activeClassTarget, demoMode)}
                    >
                      Retry
                    </button>
                  </div>
                )}

                <div className="class-roster-card">
                  <div className="table-wrap">
                    <table className="roster-table class-directory-table">
                      <thead>
                        <tr>
                          <th>ROLL NO.</th>
                          <th>STUDENT NAME</th>
                          <th>ENROLLMENT NO.</th>
                          <th>LAB BATCH</th>
                          <th>ATTENDANCE %</th>
                          <th>DEVICE PASSKEY</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {classRosterLoading && !classRoster ? (
                          <tr>
                            <td colSpan={7} className="empty-row">
                              Loading enrolled students…
                            </td>
                          </tr>
                        ) : filteredClassStudents.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="empty-row">
                              {classDirectoryOptions.length === 0
                                ? "No assigned classes available."
                                : "No students match this class filter."}
                            </td>
                          </tr>
                        ) : (
                          filteredClassStudents.map((student) => {
                            const pctTone =
                              student.attendance_pct >= 75
                                ? "is-good"
                                : student.attendance_pct >= 60
                                  ? "is-warn"
                                  : "is-low"
                            return (
                              <tr
                                key={student.enrollment_no}
                                className="clickable-student-row"
                                tabIndex={0}
                                role="button"
                                aria-label={`Open attendance profile for ${student.student_name}`}
                                onClick={() => void openStudentDrawer(student.enrollment_no)}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter" || event.key === " ") {
                                    event.preventDefault()
                                    void openStudentDrawer(student.enrollment_no)
                                  }
                                }}
                              >
                                <td className="roll-number">{student.roll_no}</td>
                                <td>
                                  <div className="student-cell">
                                    <span className="student-avatar">{initials(student.student_name)}</span>
                                    <span className="student-name">{student.student_name}</span>
                                  </div>
                                </td>
                                <td className="mono-text">{student.enrollment_no}</td>
                                <td>
                                  <span className="batch-label">{student.lab_batch ?? "Full Class"}</span>
                                </td>
                                <td>
                                  <div className="directory-pct-cell">
                                    <span className={`pct-badge ${pctTone}`}>{student.attendance_pct}%</span>
                                    <div className="tiny-progress">
                                      <i style={{ width: `${Math.min(100, Math.max(0, student.attendance_pct))}%` }} />
                                    </div>
                                    <small className="muted-cell">
                                      {student.attended}/{student.total}
                                    </small>
                                  </div>
                                </td>
                                <td>
                                  {student.biometric_enrolled ? (
                                    <span
                                      className="passkey-pill is-bound"
                                      title={student.device_label ?? "Passkey bound"}
                                    >
                                      <ShieldCheck size={11} />
                                      Bound
                                    </span>
                                  ) : (
                                    <span className="passkey-pill is-unbound">Not enrolled</span>
                                  )}
                                </td>
                                <td className="row-chevron-cell">
                                  <ChevronRight size={15} />
                                </td>
                              </tr>
                            )
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>

              <section className="section-block device-reset-card" aria-label="Reset Student Bound Device">
                <div className="device-reset-header">
                  <div className="device-reset-title">
                    <span className="device-reset-icon">
                      <Smartphone size={18} />
                    </span>
                    <div>
                      <div className="panel-kicker">DEVICE MANAGEMENT</div>
                      <h2>Reset Student Bound Device</h2>
                      <p>Unbind a student&apos;s registered phone passkey by enrollment number—even before starting a session.</p>
                    </div>
                  </div>
                </div>
                <form className="device-reset-form" onSubmit={handleManualPasskeyReset}>
                  <label className="device-reset-field">
                    <KeyRound size={15} />
                    <input
                      type="text"
                      value={manualResetEnrollmentNo}
                      onChange={(event) => {
                        setManualResetEnrollmentNo(event.target.value)
                        if (confirmManualReset) setConfirmManualReset(false)
                        if (manualResetFeedback) setManualResetFeedback(null)
                      }}
                      placeholder="Enrollment no. (e.g. TEST001)"
                      aria-label="Student enrollment number"
                      disabled={manualResetPending}
                    />
                  </label>
                  {confirmManualReset ? (
                    <div
                      className="device-reset-confirm-group"
                      role="group"
                      aria-label={`Confirm passkey reset for ${manualResetEnrollmentNo.trim()}`}
                    >
                      <button
                        type="submit"
                        className="button-danger device-reset-confirm-btn"
                        disabled={manualResetPending}
                      >
                        <RotateCcw size={14} />
                        {manualResetPending ? "Resetting..." : "Confirm Reset"}
                      </button>
                      <button
                        type="button"
                        className="button-secondary device-reset-cancel-btn"
                        disabled={manualResetPending}
                        onClick={() => setConfirmManualReset(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button type="submit" className="button-secondary device-reset-submit" disabled={manualResetPending}>
                      <RotateCcw size={14} />
                      {manualResetPending ? "Resetting..." : "Reset Passkey"}
                    </button>
                  )}
                </form>
                {manualResetFeedback && (
                  <div
                    className={`inline-feedback ${
                      manualResetFeedback.tone === "error"
                        ? "is-error"
                        : manualResetFeedback.tone === "info"
                          ? "is-info"
                          : "is-success"
                    }`}
                    role={manualResetFeedback.tone === "error" ? "alert" : "status"}
                  >
                    {manualResetFeedback.tone === "error" ? (
                      <AlertCircle size={15} />
                    ) : manualResetFeedback.tone === "info" ? (
                      <CircleHelp size={15} />
                    ) : (
                      <CheckCircle2 size={15} />
                    )}
                    <span>{manualResetFeedback.text}</span>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Dismiss reset feedback"
                      onClick={() => setManualResetFeedback(null)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                )}
              </section>
            </>
          )}

          {view === "Live Session" && (
            <>
              <div className="page-heading live-heading">
                <div>
                  <div className="eyebrow">
                    <span className={`eyebrow-dot ${session?.status === "CLOSED" ? "dot-closed" : ""}`} />
                    LIVE ATTENDANCE SESSION
                  </div>
                  <h1>{selectedAssignment?.subject_name ?? "Attendance session"}</h1>
                  <p>
                    {selectedAssignment
                      ? `${selectedAssignment.subject_id} · ${classLabel(selectedAssignment)} · ${
                          selectedAssignment.lab_batch ? `Lab Batch ${selectedAssignment.lab_batch}` : "Full Class Lecture"
                        } · ${selectedAssignment.room_no}`
                      : "No session selected yet. Start from an assignment to begin."}
                  </p>
                </div>
                <div className="session-header-status">
                  <StatusPill status={session?.status ?? "CLOSED"} />
                  <span>Session {session ? `#${session.session_id}` : "—"}</span>
                </div>
              </div>

              {session && selectedAssignment ? (
                <>
                  <div className="session-layout">
                    <section className={`qr-panel ${projector ? "projector-mode" : ""}`}>
                      <div className="qr-panel-header">
                        <div>
                          <div className="panel-kicker">STUDENT CHECK-IN</div>
                          <h2>Scan to mark attendance</h2>
                          <p>Students can scan this code using the Smart Presence app.</p>
                        </div>
                        <button className={`projector-toggle ${projector ? "is-on" : ""}`} onClick={() => setProjector(!projector)}>
                          <span className="projector-switch">
                            <i />
                          </span>
                          <span>Projector mode</span>
                        </button>
                      </div>

                      <div className="qr-center">
                        <div className="qr-frame" ref={view === "Live Session" ? qrContainerRef : undefined}>
                          {session.status === "CLOSED" ? (
                            <div
                              className="qr-closed-placeholder"
                              style={{ width: projector ? 248 : 210, height: projector ? 248 : 210 }}
                              role="status"
                              aria-label="QR Invalidated · Session Closed"
                            >
                              <Lock size={projector ? 34 : 28} />
                              <strong>QR Invalidated · Session Closed</strong>
                              <span>Students can no longer check in with this code.</span>
                            </div>
                          ) : qrImageUrl ? (
                            <img
                              src={qrImageUrl}
                              alt="Attendance Session QR Code"
                              className="qr-image"
                              style={{ width: projector ? 248 : 210, height: projector ? 248 : 210 }}
                            />
                          ) : (
                            <>
                              <QRCodeSVG
                                value={session.session_token}
                                size={projector ? 248 : 210}
                                level="H"
                                includeMargin
                                fgColor="#172554"
                                bgColor="#ffffff"
                              />
                              <div className="qr-center-mark">
                                <Radio size={17} />
                              </div>
                            </>
                          )}
                        </div>
                        <div className="token-label">SESSION STATUS</div>
                        <div className="token-pill">
                          <span>Session #{session.session_id} · {session.status}</span>
                          <ShieldCheck size={15} />
                        </div>
                        {session.status === "OPEN" && (
                          <button type="button" className="button-secondary qr-download-btn" onClick={downloadQrPng}>
                            <Download size={14} />
                            Download QR
                          </button>
                        )}
                        <div className="qr-helper">
                          <ShieldCheck size={15} />
                          Unique to this class session
                        </div>
                      </div>

                      <div className="qr-panel-footer">
                        <div className="timer-block">
                          <span className="footer-label">SESSION DURATION</span>
                          <strong>{elapsedLabel}</strong>
                        </div>
                        <div className={`ble-footer-pill ${session.ble_required ? "is-enabled" : "is-off"}`}>
                          <Bluetooth size={14} />
                          <span>
                            <strong>
                              {session.ble_required
                                ? session.ble_strict
                                  ? "BLE Strict (Web Bluetooth)"
                                  : "BLE Optional (iOS fallback)"
                                : "BLE Proximity Off"}
                            </strong>
                            {session.ble_required && (
                              <small>
                                {session.ble_beacon_name ||
                                  (session.ble_service_uuid ? "Laptop BLE Service Active" : defaultBeaconName(selectedAssignment.room_no))}
                              </small>
                            )}
                          </span>
                        </div>
                        <div className="future-indicator">
                          <span className="future-dot" />
                          <span>
                            <strong>{demoMode ? "Demo Mode" : "Live Polling"}</strong>
                            <small>{demoMode ? "Simulated roster" : "Syncing every 4s"}</small>
                          </span>
                          <Wifi size={16} />
                        </div>
                      </div>
                    </section>

                    <section className="roster-panel">
                      <div className="roster-heading">
                        <div>
                          <div className="panel-kicker">02. LIVE ATTENDANCE ROSTER</div>
                          <h2>Student attendance</h2>
                          <p>{demoMode ? "Updates as students check in" : "Polling live FastAPI roster every 4 seconds"}</p>
                        </div>
                        <button
                          type="button"
                          className="button-secondary roster-export-btn"
                          disabled={students.length === 0}
                          onClick={exportLiveRosterCsv}
                        >
                          <Download size={13} />
                          Export Roster CSV
                        </button>
                      </div>

                      <div className="roster-progress">
                        <div className="progress-label">
                          <span>
                            <strong>{presentCount}</strong> / {totalStudents} marked present
                          </span>
                          <span>{presentPercent}%</span>
                        </div>
                        <div className="progress-track">
                          <div style={{ width: `${presentPercent}%` }} />
                        </div>
                        <div className="roster-counts">
                          <span>
                            <i className="count-present-dot" />
                            {presentCount} present
                          </span>
                          <span>
                            <i className="count-pending-dot" />
                            {pendingCount} pending
                          </span>
                          <span>
                            <i className="count-absent-dot" />
                            {absentCount} absent
                          </span>
                        </div>
                      </div>

                      <div className="roster-tools">
                        <div className="roster-tabs">
                          {(["All", "PRESENT", "PENDING", "ABSENT"] as RosterFilter[]).map((item) => {
                            const label =
                              item === "All"
                                ? `All (${totalStudents})`
                                : item === "PRESENT"
                                  ? `Present (${presentCount})`
                                  : item === "PENDING"
                                    ? `Pending (${pendingCount})`
                                    : `Absent (${absentCount})`
                            return (
                              <button
                                key={item}
                                className={filter === item ? "roster-tab active" : "roster-tab"}
                                onClick={() => setFilter(item)}
                              >
                                {label}
                              </button>
                            )
                          })}
                        </div>
                        <label className="search-field">
                          <Search size={15} />
                          <input
                            ref={rosterSearchRef}
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder="Search students"
                            aria-label="Search students"
                          />
                          <kbd>⌘ K</kbd>
                        </label>
                      </div>

                      {rosterResetFeedback && (
                        <div
                          className={`inline-feedback roster-feedback ${
                            rosterResetFeedback.tone === "error"
                              ? "is-error"
                              : rosterResetFeedback.tone === "info"
                                ? "is-info"
                                : "is-success"
                          }`}
                          role={rosterResetFeedback.tone === "error" ? "alert" : "status"}
                        >
                          {rosterResetFeedback.tone === "error" ? (
                            <AlertCircle size={15} />
                          ) : rosterResetFeedback.tone === "info" ? (
                            <CircleHelp size={15} />
                          ) : (
                            <CheckCircle2 size={15} />
                          )}
                          <span>{rosterResetFeedback.text}</span>
                          <button
                            type="button"
                            className="icon-button"
                            aria-label="Dismiss device reset message"
                            onClick={() => setRosterResetFeedback(null)}
                          >
                            <X size={13} />
                          </button>
                        </div>
                      )}

                      <AttendanceTable
                        students={students}
                        filter={filter}
                        query={query}
                        canOverride={Boolean(session)}
                        overridingEnrollmentNo={overridingEnrollmentNo}
                        onOverride={handleOverrideStudent}
                        resettingEnrollmentNo={resettingEnrollmentNo}
                        confirmResetEnrollmentNo={confirmResetEnrollmentNo}
                        onRequestResetDevice={(student) => {
                          setRosterResetFeedback(null)
                          setConfirmResetEnrollmentNo(student.enrollment_no)
                        }}
                        onConfirmResetDevice={handleConfirmResetStudentDevice}
                        onCancelResetDevice={() => setConfirmResetEnrollmentNo(null)}
                      />

                      {session.status === "OPEN" ? (
                        <button className="button-danger close-session-button" onClick={() => setConfirmClose(true)}>
                          <X size={16} />
                          Close Session &amp; Auto-Mark Absent
                        </button>
                      ) : (
                        <div className="closed-session-note">
                          <CheckCircle2 size={17} />
                          Session closed · QR code invalidated
                        </div>
                      )}
                    </section>
                  </div>
                  <div className="session-note">
                    <CircleHelp size={15} />
                    <span>
                      Students are marked absent only when you close the session. Any pending students who haven&apos;t checked in will be marked automatically.
                    </span>
                  </div>
                </>
              ) : (
                <div className="no-session-card">
                  <div className="no-session-icon">
                    <Radio size={23} />
                  </div>
                  <h2>Ready to take attendance?</h2>
                  <p>Configure optional BLE proximity below, then choose an assignment to generate a live session QR code.</p>
                  <div className="no-session-ble-wrap">
                    <BleBeaconConfigBar
                      bleMode={bleMode}
                      onChangeMode={setBleMode}
                      beaconName={bleBeaconName}
                      onChangeBeaconName={handleBleBeaconNameChange}
                      defaultRoomLabel={defaultBeaconName(primaryAssignment?.room_no)}
                      compact
                    />
                  </div>
                  <button className="button-primary" onClick={() => navigate("My Classes & Schedule")}>
                    View my assignments
                    <ArrowRight size={15} />
                  </button>
                </div>
              )}
            </>
          )}

          {view === "Attendance History & Reports" && (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">
                    <span className="eyebrow-dot" />
                    ATTENDANCE RECORDS
                  </div>
                  <h1>History &amp; reports</h1>
                  <p>Review past attendance sessions and export your records.</p>
                </div>
                <button className="button-primary export-button" onClick={exportCsv}>
                  <ArrowDownToLine size={16} />
                  Export CSV
                </button>
              </div>

              <section className="history-card">
                <div className="history-toolbar">
                  <div>
                    <h2>Session history</h2>
                    <p>{visibleHistory.length} attendance sessions recorded</p>
                  </div>
                  <div className="history-controls">
                    <label className="history-search">
                      <Search size={15} />
                      <input
                        value={historySearch}
                        onChange={(event) => {
                          setHistorySearch(event.target.value)
                          setHistoryPage(1)
                        }}
                        placeholder="Search sessions"
                        aria-label="Search sessions"
                      />
                    </label>
                    <label className="history-filter">
                      <Filter size={14} />
                      <select
                        value={historyFilter}
                        onChange={(event) => {
                          setHistoryFilter(event.target.value)
                          setHistoryPage(1)
                        }}
                        aria-label="Filter history"
                      >
                        <option>All sessions</option>
                        <option>This week</option>
                      </select>
                      <ChevronDown size={14} />
                    </label>
                  </div>
                </div>

                <div className="table-wrap">
                  <table className="history-table">
                    <thead>
                      <tr>
                        <th>DATE</th>
                        <th>SUBJECT</th>
                        <th>CLASS</th>
                        <th>TIME</th>
                        <th>ATTENDANCE</th>
                        <th>STATUS</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {paginatedHistory.map((row) => {
                        const total = getSessionTotal(row)
                        const pct = total > 0 ? Math.round((row.present / total) * 100) : 0
                        const subjectCode =
                          row.subject_id ?? assignmentsList.find((item) => item.assignment_id === row.assignment_id)?.subject_id
                        return (
                          <tr key={row.session_id}>
                            <td>
                              <strong>{formatDate(row.session_date)}</strong>
                            </td>
                            <td>
                              <div className="history-subject">
                                <strong>{row.subject_name}</strong>
                                <span>{subjectCode}</span>
                              </div>
                            </td>
                            <td>
                              <div className="history-class">
                                <strong>{row.branch_section}</strong>
                                <span>{row.lab_batch ? `Lab Batch ${row.lab_batch}` : "Full Class Lecture"}</span>
                              </div>
                            </td>
                            <td className="history-time">
                              {formatShortTime(row.started_at)}
                              <span> – </span>
                              {formatShortTime(row.closed_at)}
                            </td>
                            <td>
                              <div className="attendance-cell">
                                <span>
                                  {row.present} / {total}
                                </span>
                                <div className="tiny-progress">
                                  <i style={{ width: `${pct}%` }} />
                                </div>
                              </div>
                            </td>
                            <td>
                              <StatusPill status={row.status} />
                            </td>
                            <td>
                              <button className="row-detail-button" onClick={() => setDrawer(row)} aria-label={`View session ${row.session_id}`}>
                                <ChevronRight size={17} />
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                      {visibleHistory.length === 0 && (
                        <tr>
                          <td colSpan={7} className="empty-row">
                            No attendance sessions found.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="history-pagination">
                  <span>
                    {visibleHistory.length === 0 ? (
                      <>
                        Showing <strong>0</strong> of {historyList.length} sessions
                      </>
                    ) : (
                      <>
                        Showing <strong>{historyStartIndex + 1}–{Math.min(historyStartIndex + HISTORY_PAGE_SIZE, visibleHistory.length)}</strong> of{" "}
                        {visibleHistory.length} sessions
                      </>
                    )}
                  </span>
                  <div>
                    <button
                      type="button"
                      className="pagination-button"
                      aria-label="Previous page"
                      disabled={currentHistoryPage <= 1}
                      onClick={() => setHistoryPage((prev) => Math.max(1, prev - 1))}
                    >
                      <ChevronLeft size={15} />
                    </button>
                    {historyPages.map((item, index) =>
                      item === "ellipsis" ? (
                        <span key={`ellipsis-${index}`} className="pagination-ellipsis">
                          …
                        </span>
                      ) : (
                        <button
                          key={item}
                          type="button"
                          className={item === currentHistoryPage ? "pagination-current" : "pagination-button"}
                          aria-current={item === currentHistoryPage ? "page" : undefined}
                          onClick={() => setHistoryPage(item)}
                        >
                          {item}
                        </button>
                      ),
                    )}
                    <button
                      type="button"
                      className="pagination-button"
                      aria-label="Next page"
                      disabled={currentHistoryPage >= totalHistoryPages}
                      onClick={() => setHistoryPage((prev) => Math.min(totalHistoryPages, prev + 1))}
                    >
                      <ChevronRight size={15} />
                    </button>
                  </div>
                </div>
              </section>

              <div className="report-callout">
                <div className="report-icon">
                  <Sparkles size={18} />
                </div>
                <div>
                  <strong>Attendance insights</strong>
                  <span>
                    Average recorded attendance across sessions is <b>{averageAttendance}%</b>.
                  </span>
                </div>
                <button onClick={() => setToast("More insights are coming soon")}>
                  View insights
                  <ArrowRight size={14} />
                </button>
              </div>
            </>
          )}
        </main>

        <footer className="app-footer">
          <span>© {currentYear} Smart Presence</span>
          <span>
            <span className="footer-status-dot" />
            {demoMode ? "Demo environment active" : "Connected to Smart Presence API"}
          </span>
          <button onClick={() => setToast("Help center is coming soon")}>
            Help &amp; support <ArrowRight size={13} />
          </button>
        </footer>
      </div>

      {mobileNav && <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}

      {confirmClose && selectedAssignment && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (!closingSession && event.target === event.currentTarget) setConfirmClose(false)
          }}
        >
          <section className="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-description">
            <div className="confirm-icon">
              <X size={20} />
            </div>
            <h2 id="confirm-title">Close this attendance session?</h2>
            <p id="confirm-description">
              All remaining eligible students in{" "}
              <strong>{selectedAssignment.lab_batch ? `Lab Batch ${selectedAssignment.lab_batch}` : classLabel(selectedAssignment)}</strong> will be
              marked ABSENT. The session QR code will be invalidated and students won&apos;t be able to check in.
            </p>
            <div className="confirm-summary">
              <span>Students present</span>
              <strong>
                {presentCount} of {totalStudents}
              </strong>
              <span>Will be marked absent</span>
              <strong>{Math.max(0, totalStudents - presentCount)} students</strong>
            </div>
            <div className="confirm-actions">
              <button className="button-secondary" disabled={closingSession} onClick={() => setConfirmClose(false)}>
                Keep session open
              </button>
              <button className="button-danger" disabled={closingSession} onClick={() => void endSession()}>
                <X size={15} />
                {closingSession ? "Closing..." : "Close session"}
              </button>
            </div>
          </section>
        </div>
      )}

      {drawer && (() => {
        const drawerTotal = getSessionTotal(drawer)
        const drawerPct = drawerTotal > 0 ? Math.round((drawer.present / drawerTotal) * 100) : 0
        return (
        <div
          className="drawer-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDrawer(null)
          }}
        >
          <aside className="history-drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
            <div className="drawer-top">
              <button className="icon-button outlined-icon" onClick={() => setDrawer(null)} aria-label="Close details">
                <ArrowLeft size={17} />
              </button>
              <span>SESSION DETAILS</span>
              <button className="icon-button outlined-icon" onClick={() => setDrawer(null)} aria-label="Close drawer">
                <X size={17} />
              </button>
            </div>
            <div className="drawer-body">
              <div className="drawer-subject-icon">
                <BookOpen size={21} />
              </div>
              <StatusPill status={drawer.status} />
              <h2 id="drawer-title">{drawer.subject_name}</h2>
              <p>
                Session #{drawer.session_id} · {formatDate(drawer.session_date)}
              </p>
              <div className="drawer-metric">
                <div>
                  <span>Present</span>
                  <strong className="drawer-present">{drawer.present}</strong>
                </div>
                <div>
                  <span>Absent</span>
                  <strong className="drawer-absent">{drawer.absent}</strong>
                </div>
                <div>
                  <span>Attendance</span>
                  <strong>{drawerPct}%</strong>
                </div>
              </div>
              <div className="drawer-info">
                <div>
                  <span>Date</span>
                  <strong>{formatDate(drawer.session_date)}</strong>
                </div>
                <div>
                  <span>Class</span>
                  <strong>{drawer.branch_section}</strong>
                </div>
                <div>
                  <span>Batch</span>
                  <strong>{drawer.lab_batch ? `Lab Batch ${drawer.lab_batch}` : "Full class"}</strong>
                </div>
                <div>
                  <span>Session time</span>
                  <strong>
                    {formatShortTime(drawer.started_at)} – {formatShortTime(drawer.closed_at)}
                  </strong>
                </div>
              </div>
              <div className="drawer-section-title">Attendance summary</div>
              <div className="drawer-progress">
                <i style={{ width: `${drawerPct}%` }} />
              </div>
              <p className="drawer-summary">
                {drawer.present} students attended out of {drawerTotal} enrolled.
              </p>
              <button className="button-secondary drawer-export" onClick={() => void exportSessionReport(drawer)}>
                <Download size={15} />
                Export session report
              </button>
            </div>
          </aside>
        </div>
        )
      })()}

      {studentDrawerEnrollmentNo && (
        <div
          className="drawer-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              studentDrawerTargetRef.current = null
              setStudentDrawerEnrollmentNo(null)
            }
          }}
        >
          <aside className="history-drawer student-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="student-drawer-title">
            <div className="drawer-top">
              <button
                type="button"
                className="icon-button outlined-icon"
                onClick={() => {
                  studentDrawerTargetRef.current = null
                  setStudentDrawerEnrollmentNo(null)
                }}
                aria-label="Close student profile"
              >
                <ArrowLeft size={17} />
              </button>
              <span>STUDENT ATTENDANCE &amp; ACCOUNT</span>
              <div className="student-drawer-top-actions">
                {studentDetail && (
                  <button
                    type="button"
                    className="button-secondary student-csv-btn"
                    onClick={() => exportStudentCsv(studentDetail)}
                  >
                    <Download size={13} />
                    Export Student CSV
                  </button>
                )}
                <button
                  type="button"
                  className="icon-button outlined-icon"
                  onClick={() => {
                    studentDrawerTargetRef.current = null
                    setStudentDrawerEnrollmentNo(null)
                  }}
                  aria-label="Close drawer"
                >
                  <X size={17} />
                </button>
              </div>
            </div>

            <div className="drawer-body">
              {studentDetailLoading && !studentDetail ? (
                <div className="student-drawer-loading">
                  Loading attendance &amp; passkey details for {studentDrawerEnrollmentNo}…
                </div>
              ) : studentDetailError && !studentDetail ? (
                <div className="inline-feedback is-error" role="alert">
                  <AlertCircle size={15} />
                  <span>{studentDetailError}</span>
                  <button
                    type="button"
                    className="button-secondary workspace-retry-btn"
                    onClick={() => void openStudentDrawer(studentDrawerEnrollmentNo)}
                  >
                    Retry
                  </button>
                </div>
              ) : studentDetail ? (
                <>
                  <div className="student-drawer-header">
                    <div className="student-drawer-avatar">{initials(studentDetail.student.student_name)}</div>
                    <div className="student-drawer-identity">
                      <h2 id="student-drawer-title">{studentDetail.student.student_name}</h2>
                      <div className="student-drawer-meta">
                        <span className="mono-chip">{studentDetail.student.enrollment_no}</span>
                        <span className="meta-chip">Roll #{studentDetail.student.roll_no}</span>
                        <span className="meta-chip">
                          {studentDetail.student.branch} - {studentDetail.student.section}
                        </span>
                        <span className="meta-chip">
                          {studentDetail.student.lab_batch
                            ? `Lab Batch ${studentDetail.student.lab_batch}`
                            : "Full Class"}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="drawer-metric">
                    <div>
                      <span>Attended</span>
                      <strong className="drawer-present">{studentDetail.summary.attended}</strong>
                    </div>
                    <div>
                      <span>Missed</span>
                      <strong className="drawer-absent">{studentDetail.summary.missed}</strong>
                    </div>
                    <div>
                      <span>Overall %</span>
                      <strong>{studentDetail.summary.percentage}%</strong>
                    </div>
                  </div>

                  <div className="drawer-section-block">
                    <div className="drawer-section-title">Subject-wise breakdown</div>
                    {studentDetail.subject_breakdown.length === 0 ? (
                      <p className="empty-inline">No subject sessions recorded yet.</p>
                    ) : (
                      <div className="subject-breakdown-list">
                        {studentDetail.subject_breakdown.map((sub) => (
                          <div key={sub.subject_id} className="subject-breakdown-item">
                            <div className="subject-breakdown-top">
                              <span className="subject-breakdown-name">
                                <b>{sub.subject_id}</b> · {sub.subject_name}
                              </span>
                              <span className="subject-breakdown-stat">
                                {sub.attended}/{sub.total} ({sub.percentage}%)
                              </span>
                            </div>
                            <div className="drawer-progress">
                              <i style={{ width: `${Math.min(100, Math.max(0, sub.percentage))}%` }} />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="device-security-box">
                    <div className="device-security-head">
                      <div className="device-security-title">
                        <span className="device-security-icon">
                          <Smartphone size={16} />
                        </span>
                        <div>
                          <div className="panel-kicker">ACCOUNT &amp; DEVICE SECURITY</div>
                          <strong>
                            {studentDetail.student.biometric_enrolled
                              ? `Bound: ${
                                  studentDetail.student.passkeys
                                    .map((pk) => pk.device_label || "Registered passkey")
                                    .join(", ") || "Registered phone passkey"
                                }`
                              : "Not enrolled"}
                          </strong>
                          <span>
                            {studentDetail.student.biometric_enrolled
                              ? "Student attendance is locked to this device passkey."
                              : "No phone passkey bound. Student can enroll on next check-in."}
                          </span>
                        </div>
                      </div>
                      <span
                        className={`passkey-pill ${studentDetail.student.biometric_enrolled ? "is-bound" : "is-unbound"}`}
                      >
                        {studentDetail.student.biometric_enrolled ? (
                          <>
                            <ShieldCheck size={11} />
                            Bound
                          </>
                        ) : (
                          "Not enrolled"
                        )}
                      </span>
                    </div>

                    <div className="device-security-actions">
                      {confirmDrawerDeviceReset ? (
                        <div className="device-reset-confirm-group" role="group" aria-label="Confirm bound device reset">
                          <button
                            type="button"
                            className="button-danger device-reset-confirm-btn"
                            disabled={drawerResetPending}
                            onClick={() => void handleDrawerDeviceReset()}
                          >
                            <RotateCcw size={13} />
                            {drawerResetPending ? "Resetting..." : "Confirm Reset"}
                          </button>
                          <button
                            type="button"
                            className="button-secondary device-reset-cancel-btn"
                            disabled={drawerResetPending}
                            onClick={() => setConfirmDrawerDeviceReset(false)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="button-secondary drawer-reset-device-btn"
                          disabled={drawerResetPending || !studentDetail.student.biometric_enrolled}
                          title={
                            studentDetail.student.biometric_enrolled
                              ? "Reset bound phone passkey"
                              : "No bound device passkey to reset"
                          }
                          onClick={() => void handleDrawerDeviceReset()}
                        >
                          <RotateCcw size={13} />
                          Reset Bound Device
                        </button>
                      )}
                    </div>

                    {drawerResetFeedback && (
                      <div
                        className={`inline-feedback ${
                          drawerResetFeedback.tone === "error"
                            ? "is-error"
                            : drawerResetFeedback.tone === "info"
                              ? "is-info"
                              : "is-success"
                        }`}
                        role={drawerResetFeedback.tone === "error" ? "alert" : "status"}
                      >
                        {drawerResetFeedback.tone === "error" ? (
                          <AlertCircle size={14} />
                        ) : drawerResetFeedback.tone === "info" ? (
                          <CircleHelp size={14} />
                        ) : (
                          <CheckCircle2 size={14} />
                        )}
                        <span>{drawerResetFeedback.text}</span>
                      </div>
                    )}
                  </div>

                  <div className="drawer-section-block">
                    <div className="drawer-history-head">
                      <div className="drawer-section-title">Day-wise attendance history</div>
                      <span className="count-chip">{String(filteredStudentDayWise.length).padStart(2, "0")}</span>
                    </div>

                    <div className="drawer-history-tools">
                      <div className="roster-tabs">
                        {(["All", "PRESENT", "ABSENT", "PENDING"] as RosterFilter[]).map((statusOption) => (
                          <button
                            key={statusOption}
                            type="button"
                            className={studentHistoryFilter === statusOption ? "roster-tab active" : "roster-tab"}
                            onClick={() => setStudentHistoryFilter(statusOption)}
                          >
                            {statusOption === "All" ? "All" : statusOption}
                          </button>
                        ))}
                      </div>
                      <label className="search-field drawer-history-search">
                        <Search size={13} />
                        <input
                          type="text"
                          value={studentHistorySearch}
                          onChange={(event) => setStudentHistorySearch(event.target.value)}
                          placeholder="Filter subject or date..."
                          aria-label="Filter student day-wise attendance"
                        />
                      </label>
                    </div>

                    <div className="table-wrap drawer-history-table-wrap">
                      <table className="roster-table drawer-daywise-table">
                        <thead>
                          <tr>
                            <th>DATE</th>
                            <th>SUBJECT</th>
                            <th>TIME</th>
                            <th>BLE</th>
                            <th>STATUS</th>
                            <th>OVERRIDE</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredStudentDayWise.map((row) => {
                            const isPresent = row.status === "PRESENT"
                            const nextStatus: AttendanceStatus = isPresent ? "ABSENT" : "PRESENT"
                            const isRowBusy = drawerOverridingSessionId === row.session_id
                            return (
                              <tr key={`${row.session_id}-${row.assignment_id}`}>
                                <td>
                                  <div className="daywise-date-cell">
                                    <strong>{formatDate(row.session_date)}</strong>
                                    <span>{row.room_no}</span>
                                  </div>
                                </td>
                                <td>
                                  <div className="daywise-subject-cell">
                                    <strong>{row.subject_id}</strong>
                                    <span>{row.subject_name}</span>
                                  </div>
                                </td>
                                <td className="mono-text">
                                  {formatShortTime(row.started_at)} – {formatShortTime(row.closed_at)}
                                </td>
                                <td>
                                  {row.ble_verified ? (
                                    <BleVerifiedPill deviceName={row.ble_device_name} />
                                  ) : (
                                    <span className="muted-cell">—</span>
                                  )}
                                </td>
                                <td>
                                  <StatusPill status={row.status} />
                                </td>
                                <td>
                                  <button
                                    type="button"
                                    className={`override-btn ${isPresent ? "mark-absent" : "mark-present"}`}
                                    disabled={drawerOverridingSessionId !== null}
                                    onClick={() => void handleDrawerDayWiseOverride(row, nextStatus)}
                                  >
                                    {isRowBusy ? "Saving..." : isPresent ? "Mark Absent" : "Mark Present"}
                                  </button>
                                </td>
                              </tr>
                            )
                          })}
                          {filteredStudentDayWise.length === 0 && (
                            <tr>
                              <td colSpan={6} className="empty-row">
                                No attendance records match this filter.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </aside>
        </div>
      )}

      {changePasswordOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !changePasswordPending) {
              setChangePasswordOpen(false)
            }
          }}
        >
          <section
            className="confirm-modal password-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="change-password-title"
          >
            <div className="password-modal-head">
              <div className="password-modal-icon">
                <KeyRound size={19} />
              </div>
              <button
                type="button"
                className="icon-button outlined-icon"
                aria-label="Close change password modal"
                disabled={changePasswordPending}
                onClick={() => setChangePasswordOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <h2 id="change-password-title">Change password</h2>
            <p>Update your Smart Presence faculty account password. Use at least 8 characters.</p>

            {changePasswordFeedback && (
              <div
                className={`inline-feedback ${
                  changePasswordFeedback.tone === "error" ? "is-error" : "is-success"
                }`}
                role={changePasswordFeedback.tone === "error" ? "alert" : "status"}
              >
                {changePasswordFeedback.tone === "error" ? (
                  <AlertCircle size={15} />
                ) : (
                  <CheckCircle2 size={15} />
                )}
                <span>{changePasswordFeedback.text}</span>
              </div>
            )}

            <form className="password-modal-form" onSubmit={handleChangePasswordSubmit}>
              <label className="auth-field">
                <span>Current password</span>
                <div className="auth-input-wrap">
                  <Lock size={15} />
                  <input
                    type="password"
                    autoComplete="current-password"
                    placeholder="Enter current password"
                    value={currentPassword}
                    onChange={(event) => {
                      setCurrentPassword(event.target.value)
                      if (changePasswordFeedback) setChangePasswordFeedback(null)
                    }}
                    disabled={changePasswordPending}
                  />
                </div>
              </label>

              <label className="auth-field">
                <span>New password</span>
                <div className="auth-input-wrap">
                  <KeyRound size={15} />
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder="Minimum 8 characters"
                    value={newPassword}
                    onChange={(event) => {
                      setNewPassword(event.target.value)
                      if (changePasswordFeedback) setChangePasswordFeedback(null)
                    }}
                    disabled={changePasswordPending}
                  />
                </div>
              </label>

              <label className="auth-field">
                <span>Confirm new password</span>
                <div className="auth-input-wrap">
                  <ShieldCheck size={15} />
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder="Re-enter new password"
                    value={confirmPassword}
                    onChange={(event) => {
                      setConfirmPassword(event.target.value)
                      if (changePasswordFeedback) setChangePasswordFeedback(null)
                    }}
                    disabled={changePasswordPending}
                  />
                </div>
              </label>

              <div className="confirm-actions">
                <button
                  type="button"
                  className="button-secondary"
                  disabled={changePasswordPending}
                  onClick={() => setChangePasswordOpen(false)}
                >
                  {changePasswordFeedback?.tone === "success" ? "Close" : "Cancel"}
                </button>
                <button type="submit" className="button-primary" disabled={changePasswordPending}>
                  {changePasswordPending ? "Updating..." : "Update Password"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {toast && (
        <div className="toast-message" role="status">
          <CheckCircle2 size={17} />
          {toast}
          <button aria-label="Dismiss message" onClick={() => setToast("")}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
