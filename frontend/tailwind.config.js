/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: {
          950: "#070912",
          900: "#0b0f1f",
          800: "#10172a",
          700: "#1a2238",
          600: "#27314c",
          500: "#3a4666",
          400: "#6072a3",
        },
        accent: {
          DEFAULT: "#7c5cff",
          light: "#a589ff",
          glow: "#5b3dff",
        },
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "sans-serif"],
      },
      boxShadow: {
        glow: "0 0 40px -8px rgba(124, 92, 255, 0.45)",
      },
      animation: {
        "pulse-slow": "pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite",
      },
    },
  },
  plugins: [],
};
