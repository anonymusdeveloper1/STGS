import dotenv from "dotenv";
import path from "node:path";

dotenv.config();

const configuredOrigins = (process.env.FRONTEND_ORIGINS ?? process.env.FRONTEND_ORIGIN ?? "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const administrativeEmails = (process.env.ADMINISTRATIVE_REVIEW_EMAILS ?? "dean@stgs.local,scientific-council@stgs.local,hr@stgs.local")
  .split(",")
  .map((email) => email.trim())
  .filter(Boolean);

export const config = {
  port: Number(process.env.PORT ?? 4000),
  jwtSecret: process.env.JWT_SECRET ?? "dev-secret-change-me",
  sessionExpiresIn: process.env.SESSION_EXPIRES_IN ?? "8h",
  administrativeEmails,
  frontendOrigins: Array.from(new Set([
    ...configuredOrigins,
    "http://localhost:5174",
    "http://127.0.0.1:5174",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
  ])),
  uploadDir: path.resolve(process.cwd(), process.env.UPLOAD_DIR ?? "uploads"),
  maxFileSizeBytes: Number(process.env.MAX_FILE_SIZE_MB ?? 10) * 1024 * 1024,
  smtp: {
    host: process.env.SMTP_HOST?.trim() || "",
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === "true",
    user: process.env.SMTP_USER?.trim() || "",
    pass: process.env.SMTP_PASS ?? "",
    from: process.env.SMTP_FROM?.trim() || "STGS <no-reply@stgs.local>",
  },
};
