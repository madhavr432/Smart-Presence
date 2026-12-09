import type { MetadataRoute } from "next"

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Smart Presence — Faculty",
    short_name: "Smart Presence Faculty",
    description: "Manage teaching assignments, live QR attendance sessions, and faculty attendance reports.",
    start_url: "/",
    display: "standalone",
    background_color: "#EEEDFA",
    theme_color: "#EEEDFA",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
      {
        src: "/apple-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  }
}
