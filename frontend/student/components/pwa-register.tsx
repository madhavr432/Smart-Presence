"use client"

import { useEffect } from "react"

export function PwaRegister() {
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      process.env.NODE_ENV !== "production" ||
      !("serviceWorker" in navigator)
    ) {
      return
    }

    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Service worker registration may fail in unsupported contexts (e.g. insecure origin).
    })
  }, [])

  return null
}
