import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Routinee",
    short_name: "Routinee",
    description: "Plan daily tasks, track goals, and keep up with your calendar and friends.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    theme_color: "#4238A7",
    background_color: "#F5F2FF",
    categories: ["productivity", "lifestyle"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
