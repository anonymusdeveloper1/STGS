import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import multer from "multer";
import { z, ZodError } from "zod";
import type {
  ApplicationStatus as ApplicationStatusValue,
  DecisionOutcome as DecisionOutcomeValue,
  DocumentType as DocumentTypeValue,
  ExpenseReportStatus as ExpenseReportStatusValue,
  RoleName as RoleNameValue,
} from "@prisma/client";
import { config } from "./config.js";
import { prisma } from "./prisma.js";
import { authenticate, hasRole, requireRoles } from "./middleware/auth.js";
import { audit } from "./services/audit.js";
import { notifyEmailAddress, notifyRole, notifyUser } from "./services/notifications.js";
import { calculateSettlement } from "./services/settlement.js";
import { setApplicationStatus } from "./services/status.js";

const RoleName = {
  APPLICANT: "APPLICANT",
  REVIEWER: "REVIEWER",
  FINANCE: "FINANCE",
  ADMIN: "ADMIN",
} as const satisfies Record<RoleNameValue, RoleNameValue>;

const ApplicationStatus = {
  DRAFT: "DRAFT",
  SUBMITTED: "SUBMITTED",
  UNDER_REVIEW: "UNDER_REVIEW",
  APPROVED: "APPROVED",
  REFUSED: "REFUSED",
  ADVANCE_RECORDED: "ADVANCE_RECORDED",
  EXPENSE_REPORT_SUBMITTED: "EXPENSE_REPORT_SUBMITTED",
  EXPENSE_VERIFIED: "EXPENSE_VERIFIED",
  SETTLEMENT_CALCULATED: "SETTLEMENT_CALCULATED",
  PAYMENT_CONFIRMED: "PAYMENT_CONFIRMED",
  CLOSED: "CLOSED",
} as const satisfies Record<ApplicationStatusValue, ApplicationStatusValue>;

const DocumentType = {
  TRAVEL_ORDER: "TRAVEL_ORDER",
  INVITATION: "INVITATION",
  CONFERENCE_INFO: "CONFERENCE_INFO",
  COST_ESTIMATE: "COST_ESTIMATE",
  RECEIPT: "RECEIPT",
  PROOF_OF_ATTENDANCE: "PROOF_OF_ATTENDANCE",
  OTHER: "OTHER",
} as const satisfies Record<DocumentTypeValue, DocumentTypeValue>;

const DecisionOutcome = {
  APPROVED: "APPROVED",
  REFUSED: "REFUSED",
} as const satisfies Record<DecisionOutcomeValue, DecisionOutcomeValue>;

const ExpenseReportStatus = {
  SUBMITTED: "SUBMITTED",
  VERIFIED: "VERIFIED",
} as const satisfies Record<ExpenseReportStatusValue, ExpenseReportStatusValue>;

fs.mkdirSync(config.uploadDir, { recursive: true });

const app = express();

const allowedExpenseCategories = [
  "Conference fee",
  "Travel",
  "Accommodation",
  "Meals",
  "Visa",
  "Other",
] as const;

type ExpenseCategory = (typeof allowedExpenseCategories)[number];

app.use(cors({
  origin(origin, callback) {
    if (!origin || config.frontendOrigins.includes(origin)) {
      callback(null, true);
      return;
    }

    callback(new Error(`CORS blocked origin: ${origin}`));
  },
}));
app.use(express.json());

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, config.uploadDir),
    filename: (_req, file, callback) => {
      const extension = path.extname(file.originalname);
      callback(null, `${Date.now()}-${randomUUID()}${extension}`);
    },
  }),
  limits: {
    fileSize: config.maxFileSizeBytes,
  },
  fileFilter: (_req, file, callback) => {
    if (file.mimetype === "application/pdf" || file.mimetype.startsWith("image/")) {
      callback(null, true);
      return;
    }

    callback(new Error("Only PDF and image files are allowed."));
  },
});

function dateField(label: string) {
  return z.string()
    .min(1, `${label} is required.`)
    .refine((value) => !Number.isNaN(Date.parse(value)), `${label} must be a valid date.`)
    .transform((value) => new Date(value));
}

const applicationSchema = z.object({
  conferenceTitle: z.string().trim().min(3, "Conference title must be at least 3 characters."),
  destinationCity: z.string().trim().min(2, "Destination city is required."),
  destinationCountry: z.string().trim().min(2, "Destination country is required."),
  travelStartDate: dateField("Travel start date"),
  travelEndDate: dateField("Travel end date"),
  purpose: z.string().trim().min(10, "Purpose must be at least 10 characters."),
  estimatedCost: z.coerce.number().int("Estimated cost must be a whole number.").positive("Estimated cost must be greater than 0."),
  requestedAmount: z.coerce.number().int("Requested amount must be a whole number.").positive("Requested amount must be greater than 0."),
}).refine((data) => data.travelEndDate >= data.travelStartDate, {
  path: ["travelEndDate"],
  message: "Travel end date must be after start date.",
});

const decisionSchema = z.object({
  reason: z.string().min(3),
});

const advanceSchema = z.object({
  amount: z.coerce.number().int().positive(),
  method: z.string().min(2),
  reference: z.string().min(2),
  paidAt: z.coerce.date(),
});

const expenseReportSchema = z.object({
  summary: z.string().min(5),
  items: z.array(z.object({
    category: z.string().trim().min(2).refine(
      (category) => allowedExpenseCategories.includes(category as ExpenseCategory),
      `Expense category must be one of: ${allowedExpenseCategories.join(", ")}.`,
    ),
    description: z.string().min(2),
    amount: z.coerce.number().int().positive(),
  })).min(1),
});

const verifyReportSchema = z.object({
  items: z.array(z.object({
    id: z.string().min(1),
    verifiedAmount: z.coerce.number().int().min(0),
  })).optional(),
});

const paymentConfirmationSchema = z.object({
  settlementId: z.string().optional(),
  method: z.string().min(2),
  reference: z.string().min(2),
  confirmedAt: z.coerce.date(),
});

const deadlineExceptionSchema = z.object({
  justification: z.string().trim().min(10, "A justification of at least 10 characters is required."),
});

const eligibilitySchema = z.object({
  eligible: z.boolean(),
});

function asyncHandler(handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function publicUser(user: {
  id: string;
  email: string;
  name: string;
  roles: { name: RoleNameValue }[];
  employee?: { id: string; eligible: boolean } | null;
}) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    roles: user.roles.map((role) => role.name),
    employeeId: user.employee?.id,
    eligibleEmployee: user.employee?.eligible ?? false,
  };
}

function canAccessApplication(req: Request, application: { applicantId: string }) {
  if (hasRole(req, RoleName.ADMIN) || hasRole(req, RoleName.REVIEWER) || hasRole(req, RoleName.FINANCE)) {
    return true;
  }

  return application.applicantId === req.user?.employeeId;
}

async function getApplicationOr404(id: string) {
  return prisma.grantApplication.findUnique({
    where: { id },
    include: {
      applicant: {
        include: {
          user: {
            select: { id: true, email: true, name: true },
          },
        },
      },
      documents: {
        orderBy: { uploadedAt: "desc" },
      },
      decisions: {
        orderBy: { decidedAt: "desc" },
        include: {
          decisionMaker: {
            select: { id: true, name: true, email: true },
          },
        },
      },
      statusHistory: {
        orderBy: { createdAt: "asc" },
      },
      advancePayment: true,
      expenseReport: {
        include: {
          items: true,
          settlement: true,
          statusHistory: {
            orderBy: { createdAt: "asc" },
          },
          deadlineExceptions: {
            orderBy: { createdAt: "desc" },
          },
        },
      },
      paymentConfirmations: true,
      deadlineExceptions: {
        orderBy: { createdAt: "desc" },
      },
    },
  });
}

async function requireApplicationAccess(req: Request, res: Response) {
  const application = await getApplicationOr404(routeParam(req, "id"));

  if (!application) {
    res.status(404).json({ message: "Application not found." });
    return null;
  }

  if (!canAccessApplication(req, application)) {
    res.status(403).json({ message: "You cannot access this application." });
    return null;
  }

  return application;
}

function requireUser(req: Request) {
  if (!req.user) {
    throw new Error("Authenticated user missing from request.");
  }

  return req.user;
}

function routeParam(req: Request, name: string) {
  const value = req.params[name];
  return Array.isArray(value) ? value[0] : value;
}

const requiredSubmissionDocuments = [
  DocumentType.INVITATION,
  DocumentType.CONFERENCE_INFO,
  DocumentType.COST_ESTIMATE,
];
const requiredApprovalDocuments = [DocumentType.TRAVEL_ORDER];
const requiredExpenseDocuments = [DocumentType.RECEIPT, DocumentType.PROOF_OF_ATTENDANCE];
const auditReadyStatuses: ApplicationStatusValue[] = [
  ApplicationStatus.APPROVED,
  ApplicationStatus.ADVANCE_RECORDED,
  ApplicationStatus.EXPENSE_REPORT_SUBMITTED,
  ApplicationStatus.EXPENSE_VERIFIED,
  ApplicationStatus.SETTLEMENT_CALCULATED,
  ApplicationStatus.PAYMENT_CONFIRMED,
  ApplicationStatus.CLOSED,
];

function documentLabel(type: DocumentTypeValue) {
  return type.replaceAll("_", " ").toLowerCase();
}

function missingDocumentMessage(types: DocumentTypeValue[]) {
  return `Missing required documents: ${types.map(documentLabel).join(", ")}.`;
}

function safeStoredPath(storagePath: string) {
  const resolved = path.resolve(storagePath);
  const uploadRoot = config.uploadDir.endsWith(path.sep) ? config.uploadDir : `${config.uploadDir}${path.sep}`;

  if (!resolved.startsWith(uploadRoot)) {
    throw new Error("Document storage path is outside the configured upload directory.");
  }

  return resolved;
}

function archiveName(value: string) {
  const normalized = value.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return (normalized || "document").slice(0, 96);
}

function octal(value: number, bytes: number) {
  const text = value.toString(8).slice(-(bytes - 1));
  return text.padStart(bytes - 1, "0") + "\0";
}

function tarHeader(name: string, size: number, mtime: number) {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, "utf8");
  header.write(octal(0o644, 8), 100, 8, "ascii");
  header.write(octal(0, 8), 108, 8, "ascii");
  header.write(octal(0, 8), 116, 8, "ascii");
  header.write(octal(size, 12), 124, 12, "ascii");
  header.write(octal(mtime, 12), 136, 12, "ascii");
  header.fill(" ", 148, 156);
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");

  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 32;
  return header;
}

async function writeFileToTar(res: Response, filePath: string, name: string) {
  const stats = await fs.promises.stat(filePath);
  res.write(tarHeader(name, stats.size, Math.floor(stats.mtimeMs / 1000)));

  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => {
      if (!res.write(chunk)) {
        stream.pause();
        res.once("drain", () => stream.resume());
      }
    });
    stream.on("end", resolve);
    stream.on("error", reject);
  });

  const padding = (512 - (stats.size % 512)) % 512;
  if (padding > 0) {
    res.write(Buffer.alloc(padding, 0));
  }
}

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.post("/api/auth/login", asyncHandler(async (req, res) => {
  const credentials = z.object({
    email: z.string().email(),
    password: z.string().min(1),
  }).parse(req.body);

  const user = await prisma.user.findUnique({
    where: { email: credentials.email },
    include: { roles: true, employee: true },
  });

  if (!user || !user.active) {
    await prisma.auditLog.create({
      data: {
        userRole: "ANONYMOUS",
        action: "LOGIN_FAILED",
        objectType: "User",
        objectId: credentials.email,
        result: "FAILED",
      },
    });
    return res.status(401).json({ message: "Invalid email or password." });
  }

  const passwordMatches = await bcrypt.compare(credentials.password, user.passwordHash);
  if (!passwordMatches) {
    await prisma.auditLog.create({
      data: {
        userId: user.id,
        userRole: user.roles[0]?.name ?? "UNKNOWN",
        action: "LOGIN_FAILED",
        objectType: "User",
        objectId: user.id,
        result: "FAILED",
      },
    });
    return res.status(401).json({ message: "Invalid email or password." });
  }

  const token = jwt.sign(
    { sub: user.id },
    config.jwtSecret,
    { expiresIn: config.sessionExpiresIn as jwt.SignOptions["expiresIn"] },
  );

  await prisma.auditLog.create({
    data: {
      userId: user.id,
      userRole: user.roles[0]?.name ?? "UNKNOWN",
      action: "LOGIN_SUCCESS",
      objectType: "User",
      objectId: user.id,
      result: "SUCCESS",
    },
  });

  res.json({ token, user: publicUser(user) });
}));

app.use("/api", authenticate);

app.get("/api/auth/me", asyncHandler(async (req, res) => {
  const user = requireUser(req);
  res.json({ user });
}));

app.get("/api/applications", asyncHandler(async (req, res) => {
  const user = requireUser(req);
  const canSeeAll = hasRole(req, RoleName.ADMIN) || hasRole(req, RoleName.REVIEWER) || hasRole(req, RoleName.FINANCE);

  const applications = await prisma.grantApplication.findMany({
    where: canSeeAll ? undefined : { applicantId: user.employeeId },
    orderBy: { updatedAt: "desc" },
    include: {
      applicant: {
        include: {
          user: {
            select: { id: true, email: true, name: true },
          },
        },
      },
      documents: true,
      decisions: {
        orderBy: { decidedAt: "desc" },
      },
      advancePayment: true,
      expenseReport: {
        include: {
          items: true,
          settlement: true,
          statusHistory: {
            orderBy: { createdAt: "asc" },
          },
          deadlineExceptions: {
            orderBy: { createdAt: "desc" },
          },
        },
      },
      paymentConfirmations: true,
      deadlineExceptions: {
        orderBy: { createdAt: "desc" },
      },
    },
  });

  res.json({ applications });
}));

app.post("/api/applications", requireRoles(RoleName.APPLICANT), asyncHandler(async (req, res) => {
  const user = requireUser(req);
  if (!user.employeeId || !user.eligibleEmployee) {
    return res.status(403).json({ message: "Only eligible employees can create grant applications." });
  }

  const data = applicationSchema.parse(req.body);

  const application = await prisma.grantApplication.create({
    data: {
      ...data,
      applicantId: user.employeeId,
      statusHistory: {
        create: {
          status: ApplicationStatus.DRAFT,
          changedById: user.id,
          note: "Draft created.",
        },
      },
    },
  });

  await audit(req, {
    action: "APPLICATION_DRAFT_CREATED",
    objectType: "GrantApplication",
    objectId: application.id,
  });

  res.status(201).json({ application });
}));

app.get("/api/applications/:id", asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  res.json({ application });
}));

app.put("/api/applications/:id", requireRoles(RoleName.APPLICANT), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  if (application.applicantId !== req.user?.employeeId) {
    return res.status(403).json({ message: "Only the owner can update this application." });
  }

  const editableStatuses: ApplicationStatusValue[] = [ApplicationStatus.DRAFT, ApplicationStatus.REFUSED];
  if (!editableStatuses.includes(application.status)) {
    return res.status(409).json({ message: "Only draft or refused applications can be edited." });
  }

  const data = applicationSchema.parse(req.body);
  const updated = await prisma.grantApplication.update({
    where: { id: application.id },
    data: {
      ...data,
      status: ApplicationStatus.DRAFT,
    },
  });

  await audit(req, {
    action: "APPLICATION_UPDATED",
    objectType: "GrantApplication",
    objectId: application.id,
  });

  res.json({ application: updated });
}));

app.post("/api/applications/:id/documents", requireRoles(RoleName.APPLICANT), upload.single("file"), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  if (!req.file) {
    return res.status(400).json({ message: "A file is required." });
  }

  const type = z.nativeEnum(DocumentType).parse(req.body.type);
  const user = requireUser(req);

  if (application.applicantId !== user.employeeId) {
    return res.status(403).json({ message: "Only the applicant who owns this application can upload documents." });
  }

  const document = await prisma.applicationDocument.create({
    data: {
      applicationId: application.id,
      uploadedById: user.id,
      type,
      originalName: req.file.originalname,
      storedName: req.file.filename,
      mimeType: req.file.mimetype,
      size: req.file.size,
      storagePath: req.file.path,
    },
  });

  await audit(req, {
    action: "DOCUMENT_UPLOADED",
    objectType: "ApplicationDocument",
    objectId: document.id,
    metadata: {
      applicationId: application.id,
      type,
      originalName: req.file.originalname,
    },
  });

  res.status(201).json({ document });
}));

app.get("/api/documents/:id/download", asyncHandler(async (req, res) => {
  const document = await prisma.applicationDocument.findUnique({
    where: { id: routeParam(req, "id") },
    include: {
      application: true,
    },
  });

  if (!document) {
    return res.status(404).json({ message: "Document not found." });
  }

  if (!canAccessApplication(req, document.application)) {
    return res.status(403).json({ message: "You cannot download this document." });
  }

  const filePath = safeStoredPath(document.storagePath);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ message: "Stored document file was not found." });
  }

  await audit(req, {
    action: "DOCUMENT_DOWNLOADED",
    objectType: "ApplicationDocument",
    objectId: document.id,
    metadata: {
      applicationId: document.applicationId,
      type: document.type,
    },
  });

  return res.download(filePath, document.originalName);
}));

app.get("/api/applications/:id/documents/bulk-download", requireRoles(RoleName.REVIEWER, RoleName.ADMIN), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  if (!auditReadyStatuses.includes(application.status)) {
    return res.status(409).json({ message: "Bulk document download is available only for approved applications." });
  }

  if (application.documents.length === 0) {
    return res.status(404).json({ message: "No documents are available for this application." });
  }

  await audit(req, {
    action: "DOCUMENTS_BULK_DOWNLOADED",
    objectType: "GrantApplication",
    objectId: application.id,
    metadata: {
      documentCount: application.documents.length,
      requirement: "SI-05",
    },
  });

  res.setHeader("Content-Type", "application/x-tar");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${archiveName(application.conferenceTitle)}-documents.tar"`,
  );

  for (const document of application.documents) {
    const filePath = safeStoredPath(document.storagePath);
    if (!fs.existsSync(filePath)) continue;

    const name = archiveName(`${document.type}-${document.originalName}`);
    await writeFileToTar(res, filePath, name);
  }

  res.end(Buffer.alloc(1024, 0));
}));

function addWorkingDays(date: Date, days: number) {
  const result = new Date(date);
  let remaining = days;
  while (remaining > 0) {
    result.setDate(result.getDate() + 1);
    const day = result.getDay();
    if (day !== 0 && day !== 6) {
      remaining -= 1;
    }
  }
  result.setHours(23, 59, 59, 999);
  return result;
}

function expenseReportDeadline(application: { travelEndDate: Date }) {
  return addWorkingDays(application.travelEndDate, 2);
}

function hasDeadlineException(application: { deadlineExceptions?: unknown[] }) {
  return Boolean(application.deadlineExceptions?.length);
}

function csvCell(value: unknown) {
  const text = value instanceof Date ? value.toISOString() : String(value ?? "");
  return `"${text.replaceAll("\"", "\"\"")}"`;
}

app.post("/api/applications/:id/submit", requireRoles(RoleName.APPLICANT), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  if (application.applicantId !== req.user?.employeeId) {
    return res.status(403).json({ message: "Only the owner can submit this application." });
  }

  const existingTypes = new Set(application.documents.map((document) => document.type));
  const missing = requiredSubmissionDocuments.filter((type) => !existingTypes.has(type));
  if (missing.length > 0) {
    await audit(req, {
      action: "APPLICATION_SUBMISSION_BLOCKED",
      objectType: "GrantApplication",
      objectId: application.id,
      result: "FAILED",
      metadata: { missingDocuments: missing },
    });

    return res.status(400).json({
      message: missingDocumentMessage(missing),
      missingDocuments: missing,
    });
  }

  await prisma.$transaction(async (tx) => {
    await tx.grantApplication.update({
      where: { id: application.id },
      data: {
        status: ApplicationStatus.SUBMITTED,
        submittedAt: new Date(),
      },
    });

    await tx.statusHistory.create({
      data: {
        applicationId: application.id,
        status: ApplicationStatus.SUBMITTED,
        changedById: req.user?.id,
        note: "Application submitted for review.",
      },
    });
  });

  await notifyRole(RoleName.REVIEWER, {
    applicationId: application.id,
    type: "APPLICATION_SUBMITTED",
    subject: "New travel grant application submitted",
    message: `${req.user?.name} submitted an application for ${application.conferenceTitle}.`,
  });

  await Promise.all(config.administrativeEmails.map((recipientEmail) =>
    notifyEmailAddress({
      recipientEmail,
      applicationId: application.id,
      type: "APPLICATION_SUBMITTED_ADMIN_COPY",
      subject: "Travel grant application submitted",
      message: `${req.user?.name} submitted an application for ${application.conferenceTitle}.`,
    }),
  ));

  await notifyUser({
    recipientId: req.user?.id,
    applicationId: application.id,
    type: "APPLICATION_SUBMITTED",
    subject: "Application submitted",
    message: "Your travel grant application was submitted successfully.",
  });

  await audit(req, {
    action: "APPLICATION_SUBMITTED",
    objectType: "GrantApplication",
    objectId: application.id,
  });

  const updated = await getApplicationOr404(application.id);
  res.json({ application: updated });
}));

app.get("/api/applications/:id/timeline", asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  res.json({ timeline: application.statusHistory });
}));

app.post("/api/applications/:id/approve", requireRoles(RoleName.REVIEWER, RoleName.ADMIN), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  const { reason } = decisionSchema.parse(req.body);
  const existingTypes = new Set(application.documents.map((document) => document.type));
  const missingApprovalDocuments = requiredApprovalDocuments.filter((type) => !existingTypes.has(type));
  if (missingApprovalDocuments.length > 0) {
    await audit(req, {
      action: "APPLICATION_APPROVAL_BLOCKED",
      objectType: "GrantApplication",
      objectId: application.id,
      result: "FAILED",
      metadata: { missingDocuments: missingApprovalDocuments },
    });

    return res.status(400).json({
      message: missingDocumentMessage(missingApprovalDocuments),
      missingDocuments: missingApprovalDocuments,
    });
  }

  const budgetYear = application.travelStartDate.getFullYear();
  const budget = await prisma.budget.findUnique({ where: { year: budgetYear } });
  if (!budget) {
    return res.status(400).json({ message: `No budget configured for ${budgetYear}.` });
  }

  const available = budget.totalAmount - budget.reservedAmount - budget.spentAmount;
  if (available < application.requestedAmount) {
    return res.status(409).json({
      message: "Annual budget is insufficient for this approval.",
      available,
      requestedAmount: application.requestedAmount,
    });
  }

  await prisma.$transaction(async (tx) => {
    await tx.applicationDecision.create({
      data: {
        applicationId: application.id,
        decisionMakerId: req.user!.id,
        outcome: DecisionOutcome.APPROVED,
        reason,
      },
    });

    await tx.budget.update({
      where: { id: budget.id },
      data: {
        reservedAmount: {
          increment: application.requestedAmount,
        },
      },
    });

    await setApplicationStatus(tx, {
      applicationId: application.id,
      status: ApplicationStatus.APPROVED,
      changedById: req.user!.id,
      note: reason,
    });
  });

  await notifyUser({
    recipientId: application.applicant.user.id,
    applicationId: application.id,
    type: "APPLICATION_APPROVED",
    subject: "Travel grant application approved",
    message: `Your application for ${application.conferenceTitle} was approved.`,
  });

  await audit(req, {
    action: "APPLICATION_APPROVED",
    objectType: "GrantApplication",
    objectId: application.id,
    metadata: { reason },
  });

  const updated = await getApplicationOr404(application.id);
  res.json({ application: updated });
}));

app.post("/api/applications/:id/refuse", requireRoles(RoleName.REVIEWER, RoleName.ADMIN), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  const { reason } = decisionSchema.parse(req.body);

  await prisma.$transaction(async (tx) => {
    await tx.applicationDecision.create({
      data: {
        applicationId: application.id,
        decisionMakerId: req.user!.id,
        outcome: DecisionOutcome.REFUSED,
        reason,
      },
    });

    await setApplicationStatus(tx, {
      applicationId: application.id,
      status: ApplicationStatus.REFUSED,
      changedById: req.user!.id,
      note: reason,
    });
  });

  await notifyUser({
    recipientId: application.applicant.user.id,
    applicationId: application.id,
    type: "APPLICATION_REFUSED",
    subject: "Travel grant application refused",
    message: `Your application for ${application.conferenceTitle} was refused. Reason: ${reason}`,
  });

  await audit(req, {
    action: "APPLICATION_REFUSED",
    objectType: "GrantApplication",
    objectId: application.id,
    metadata: { reason },
  });

  const updated = await getApplicationOr404(application.id);
  res.json({ application: updated });
}));

app.post("/api/applications/:id/advance", requireRoles(RoleName.FINANCE, RoleName.ADMIN), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  const advanceStatuses: ApplicationStatusValue[] = [ApplicationStatus.APPROVED, ApplicationStatus.ADVANCE_RECORDED];
  if (!advanceStatuses.includes(application.status)) {
    return res.status(409).json({ message: "Advance can only be recorded for approved applications." });
  }

  const data = advanceSchema.parse(req.body);
  const advance = await prisma.advancePayment.upsert({
    where: { applicationId: application.id },
    update: {
      ...data,
      recordedById: req.user!.id,
    },
    create: {
      ...data,
      applicationId: application.id,
      recordedById: req.user!.id,
    },
  });

  await setApplicationStatus(prisma, {
    applicationId: application.id,
    status: ApplicationStatus.ADVANCE_RECORDED,
    changedById: req.user!.id,
    note: `Advance recorded: ${data.amount} denars.`,
  });

  await notifyUser({
    recipientId: application.applicant.user.id,
    applicationId: application.id,
    type: "ADVANCE_RECORDED",
    subject: "Travel advance recorded",
    message: `Finance recorded an advance payment of ${data.amount} denars.`,
  });

  await audit(req, {
    action: "ADVANCE_RECORDED",
    objectType: "AdvancePayment",
    objectId: advance.id,
    metadata: { applicationId: application.id, amount: data.amount },
  });

  const updated = await getApplicationOr404(application.id);
  res.json({ application: updated });
}));

app.post("/api/applications/:id/deadline-exceptions", requireRoles(RoleName.REVIEWER, RoleName.ADMIN), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  const eligibleStatuses: ApplicationStatusValue[] = [
    ApplicationStatus.APPROVED,
    ApplicationStatus.ADVANCE_RECORDED,
    ApplicationStatus.EXPENSE_REPORT_SUBMITTED,
    ApplicationStatus.EXPENSE_VERIFIED,
  ];
  if (!eligibleStatuses.includes(application.status)) {
    return res.status(409).json({ message: "Deadline exceptions are available after application approval." });
  }

  const data = deadlineExceptionSchema.parse(req.body);
  const exception = await prisma.deadlineException.create({
    data: {
      applicationId: application.id,
      expenseReportId: application.expenseReport?.id,
      justification: data.justification,
      grantedById: req.user!.id,
      grantedByRole: req.user!.roles[0] ?? RoleName.ADMIN,
    },
  });

  await notifyUser({
    recipientId: application.applicant.user.id,
    applicationId: application.id,
    type: "DEADLINE_EXCEPTION_GRANTED",
    subject: "Expense report deadline exception approved",
    message: `A deadline exception was approved for ${application.conferenceTitle}.`,
  });

  await audit(req, {
    action: "DEADLINE_EXCEPTION_GRANTED",
    objectType: "DeadlineException",
    objectId: exception.id,
    metadata: {
      applicationId: application.id,
      expenseReportId: application.expenseReport?.id,
      requirement: "FR-17",
    },
  });

  const updated = await getApplicationOr404(application.id);
  res.status(201).json({ application: updated, exception });
}));

app.post("/api/applications/:id/expense-report", requireRoles(RoleName.APPLICANT), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  if (application.applicantId !== req.user?.employeeId) {
    return res.status(403).json({ message: "Only the owner can submit the expense report." });
  }

  const expenseReportStatuses: ApplicationStatusValue[] = [ApplicationStatus.APPROVED, ApplicationStatus.ADVANCE_RECORDED];
  if (!expenseReportStatuses.includes(application.status)) {
    return res.status(409).json({ message: "Expense reports can only be submitted after approval or advance recording." });
  }

  const deadline = expenseReportDeadline(application);
  if (new Date() > deadline && !hasDeadlineException(application)) {
    await audit(req, {
      action: "EXPENSE_REPORT_SUBMISSION_BLOCKED",
      objectType: "GrantApplication",
      objectId: application.id,
      result: "FAILED",
      metadata: {
        reason: "DEADLINE_PASSED",
        deadline: deadline.toISOString(),
        requirement: "FR-17",
      },
    });

    return res.status(409).json({
      message: `Expense report deadline passed on ${deadline.toISOString().slice(0, 10)}. An authorized deadline exception is required.`,
      deadline: deadline.toISOString(),
    });
  }

  const existingTypes = new Set(application.documents.map((document) => document.type));
  const missingExpenseDocuments = requiredExpenseDocuments.filter((type) => !existingTypes.has(type));
  if (missingExpenseDocuments.length > 0) {
    await audit(req, {
      action: "EXPENSE_REPORT_SUBMISSION_BLOCKED",
      objectType: "GrantApplication",
      objectId: application.id,
      result: "FAILED",
      metadata: { missingDocuments: missingExpenseDocuments },
    });

    return res.status(400).json({
      message: missingDocumentMessage(missingExpenseDocuments),
      missingDocuments: missingExpenseDocuments,
    });
  }

  const data = expenseReportSchema.parse(req.body);
  const report = await prisma.expenseReport.upsert({
    where: { applicationId: application.id },
    update: {
      summary: data.summary,
      status: ExpenseReportStatus.SUBMITTED,
      submittedById: req.user!.id,
      submittedAt: new Date(),
      verifiedAt: null,
      verifiedById: null,
      items: {
        deleteMany: {},
        create: data.items,
      },
    },
    create: {
      applicationId: application.id,
      submittedById: req.user!.id,
      summary: data.summary,
      items: {
        create: data.items,
      },
    },
    include: { items: true },
  });

  await prisma.expenseReportStatusHistory.create({
    data: {
      expenseReportId: report.id,
      status: ExpenseReportStatus.SUBMITTED,
      changedById: req.user!.id,
      note: "Expense report submitted.",
    },
  });

  await setApplicationStatus(prisma, {
    applicationId: application.id,
    status: ApplicationStatus.EXPENSE_REPORT_SUBMITTED,
    changedById: req.user!.id,
    note: "Expense report submitted.",
  });

  await notifyRole(RoleName.FINANCE, {
    applicationId: application.id,
    type: "EXPENSE_REPORT_SUBMITTED",
    subject: "Expense report submitted",
    message: `${req.user?.name} submitted expenses for ${application.conferenceTitle}.`,
  });

  await audit(req, {
    action: "EXPENSE_REPORT_SUBMITTED",
    objectType: "ExpenseReport",
    objectId: report.id,
    metadata: { applicationId: application.id },
  });

  const updated = await getApplicationOr404(application.id);
  res.status(201).json({ application: updated, report });
}));

app.post("/api/expense-reports/:id/verify", requireRoles(RoleName.FINANCE, RoleName.ADMIN), asyncHandler(async (req, res) => {
  const reportId = routeParam(req, "id");
  const report = await prisma.expenseReport.findUnique({
    where: { id: reportId },
    include: {
      application: true,
      items: true,
    },
  });

  if (!report) {
    return res.status(404).json({ message: "Expense report not found." });
  }

  if (!canAccessApplication(req, report.application)) {
    return res.status(403).json({ message: "You cannot access this expense report." });
  }

  const data = verifyReportSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    if (data.items) {
      for (const item of data.items) {
        await tx.expenseItem.update({
          where: { id: item.id },
          data: { verifiedAmount: item.verifiedAmount },
        });
      }
    }

    await tx.expenseReport.update({
      where: { id: report.id },
      data: {
        status: ExpenseReportStatus.VERIFIED,
        verifiedAt: new Date(),
        verifiedById: req.user!.id,
      },
    });

    await tx.expenseReportStatusHistory.create({
      data: {
        expenseReportId: report.id,
        status: ExpenseReportStatus.VERIFIED,
        changedById: req.user!.id,
        note: "Expense report verified by finance.",
      },
    });

    await setApplicationStatus(tx, {
      applicationId: report.applicationId,
      status: ApplicationStatus.EXPENSE_VERIFIED,
      changedById: req.user!.id,
      note: "Expenses verified by finance.",
    });
  });

  await audit(req, {
    action: "EXPENSE_REPORT_VERIFIED",
    objectType: "ExpenseReport",
    objectId: report.id,
    metadata: {
      applicationId: report.applicationId,
      previousStatus: report.status,
      status: ExpenseReportStatus.VERIFIED,
    },
  });

  const updatedReport = await prisma.expenseReport.findUnique({
    where: { id: report.id },
    include: {
      items: true,
      settlement: true,
      statusHistory: {
        orderBy: { createdAt: "asc" },
      },
      deadlineExceptions: {
        orderBy: { createdAt: "desc" },
      },
    },
  });

  res.json({ report: updatedReport });
}));

app.post("/api/expense-reports/:id/settlement", requireRoles(RoleName.FINANCE, RoleName.ADMIN), asyncHandler(async (req, res) => {
  const reportId = routeParam(req, "id");
  const report = await prisma.expenseReport.findUnique({
    where: { id: reportId },
    include: {
      application: {
        include: {
          applicant: {
            include: {
              user: true,
            },
          },
          advancePayment: true,
        },
      },
      items: true,
    },
  });

  if (!report) {
    return res.status(404).json({ message: "Expense report not found." });
  }

  if (report.status !== ExpenseReportStatus.VERIFIED) {
    return res.status(409).json({ message: "Expense report must be verified before settlement calculation." });
  }

  const advanceAmount = report.application.advancePayment?.amount ?? 0;
  const verifiedExpenseAmount = report.items.reduce((sum, item) => sum + (item.verifiedAmount ?? item.amount), 0);
  const settlementResult = calculateSettlement(advanceAmount, verifiedExpenseAmount);

  const settlement = await prisma.settlement.upsert({
    where: { expenseReportId: report.id },
    update: {
      calculatedById: req.user!.id,
      advanceAmount,
      verifiedExpenseAmount,
      type: settlementResult.type,
      amount: settlementResult.amount,
    },
    create: {
      expenseReportId: report.id,
      calculatedById: req.user!.id,
      advanceAmount,
      verifiedExpenseAmount,
      type: settlementResult.type,
      amount: settlementResult.amount,
    },
  });

  await setApplicationStatus(prisma, {
    applicationId: report.applicationId,
    status: ApplicationStatus.SETTLEMENT_CALCULATED,
    changedById: req.user!.id,
    note: `${settlement.type}: ${settlement.amount} denars.`,
  });

  await notifyUser({
    recipientId: report.application.applicant.user.id,
    applicationId: report.applicationId,
    type: "SETTLEMENT_CALCULATED",
    subject: "Travel settlement calculated",
    message: `Settlement result: ${settlement.type}, amount: ${settlement.amount} denars.`,
  });

  await audit(req, {
    action: "SETTLEMENT_CALCULATED",
    objectType: "Settlement",
    objectId: settlement.id,
    metadata: {
      applicationId: report.applicationId,
      advanceAmount,
      verifiedExpenseAmount,
      type: settlement.type,
      amount: settlement.amount,
    },
  });

  res.json({ settlement });
}));

app.get("/api/settlements/export.csv", requireRoles(RoleName.FINANCE, RoleName.ADMIN), asyncHandler(async (req, res) => {
  const query = z.object({
    year: z.coerce.number().int().optional(),
    month: z.coerce.number().int().min(1).max(12).optional(),
  }).parse(req.query);

  const where: { createdAt?: { gte: Date; lt: Date } } = {};
  if (query.year && query.month) {
    where.createdAt = {
      gte: new Date(Date.UTC(query.year, query.month - 1, 1)),
      lt: new Date(Date.UTC(query.year, query.month, 1)),
    };
  } else if (query.year) {
    where.createdAt = {
      gte: new Date(Date.UTC(query.year, 0, 1)),
      lt: new Date(Date.UTC(query.year + 1, 0, 1)),
    };
  }

  const settlements = await prisma.settlement.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 500,
    include: {
      expenseReport: {
        include: {
          application: {
            include: {
              applicant: {
                include: {
                  user: {
                    select: { name: true, email: true },
                  },
                },
              },
              advancePayment: true,
              paymentConfirmations: true,
            },
          },
        },
      },
    },
  });

  const header = [
    "settlementId",
    "applicationId",
    "applicantName",
    "applicantEmail",
    "conferenceTitle",
    "advanceAmount",
    "verifiedExpenseAmount",
    "settlementType",
    "settlementAmount",
    "calculatedAt",
    "paymentReference",
    "paymentConfirmedAt",
  ];
  const rows = settlements.map((settlement) => {
    const application = settlement.expenseReport.application;
    const payment = application.paymentConfirmations.find((confirmation) => confirmation.settlementId === settlement.id)
      ?? application.paymentConfirmations[0];
    return [
      settlement.id,
      application.id,
      application.applicant.user.name,
      application.applicant.user.email,
      application.conferenceTitle,
      settlement.advanceAmount,
      settlement.verifiedExpenseAmount,
      settlement.type,
      settlement.amount,
      settlement.createdAt,
      payment?.reference,
      payment?.confirmedAt,
    ].map(csvCell).join(",");
  });

  await audit(req, {
    action: "SETTLEMENT_EXPORT_DOWNLOADED",
    objectType: "SettlementExport",
    metadata: {
      recordCount: settlements.length,
      year: query.year,
      month: query.month,
      requirement: "SI-02",
    },
  });

  const period = query.year ? `${query.year}${query.month ? `-${String(query.month).padStart(2, "0")}` : ""}` : "all";
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="settlements-${period}.csv"`);
  res.send([header.join(","), ...rows].join("\n"));
}));

app.post("/api/applications/:id/payment-confirmation", requireRoles(RoleName.FINANCE, RoleName.ADMIN), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  const data = paymentConfirmationSchema.parse(req.body);
  const confirmation = await prisma.paymentConfirmation.create({
    data: {
      applicationId: application.id,
      settlementId: data.settlementId,
      recordedById: req.user!.id,
      method: data.method,
      reference: data.reference,
      confirmedAt: data.confirmedAt,
    },
  });

  await setApplicationStatus(prisma, {
    applicationId: application.id,
    status: ApplicationStatus.PAYMENT_CONFIRMED,
    changedById: req.user!.id,
    note: `Payment confirmation ${data.reference}.`,
  });

  await notifyUser({
    recipientId: application.applicant.user.id,
    applicationId: application.id,
    type: "PAYMENT_CONFIRMED",
    subject: "Payment confirmation recorded",
    message: `Finance recorded payment confirmation ${data.reference}.`,
  });

  await audit(req, {
    action: "PAYMENT_CONFIRMED",
    objectType: "PaymentConfirmation",
    objectId: confirmation.id,
    metadata: { applicationId: application.id },
  });

  const updated = await getApplicationOr404(application.id);
  res.status(201).json({ application: updated, confirmation });
}));

app.get("/api/budget/current", asyncHandler(async (_req, res) => {
  const year = new Date().getFullYear();
  const budget = await prisma.budget.findUnique({ where: { year } });
  if (!budget) {
    return res.status(404).json({ message: `No budget configured for ${year}.` });
  }

  res.json({
    budget: {
      ...budget,
      availableAmount: budget.totalAmount - budget.reservedAmount - budget.spentAmount,
    },
  });
}));

app.get("/api/notifications", asyncHandler(async (req, res) => {
  const where = hasRole(req, RoleName.ADMIN) ? undefined : { recipientId: req.user?.id };
  const notifications = await prisma.notification.findMany({
    where,
    orderBy: { createdAt: "desc" },
  });

  res.json({ notifications });
}));

app.get("/api/audit-logs", requireRoles(RoleName.ADMIN, RoleName.REVIEWER), asyncHandler(async (_req, res) => {
  const logs = await prisma.auditLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      user: {
        select: { id: true, email: true, name: true },
      },
    },
  });

  res.json({ logs });
}));

app.all("/api/audit-logs/:id", requireRoles(RoleName.ADMIN, RoleName.REVIEWER), (_req, res) => {
  res.status(405).json({ message: "Audit log records are immutable and cannot be modified or deleted." });
});

app.get("/api/requirements-register", requireRoles(RoleName.ADMIN, RoleName.REVIEWER), asyncHandler(async (_req, res) => {
  const requirements = await prisma.requirementRegister.findMany({
    orderBy: { id: "asc" },
  });

  res.json({ requirements });
}));

app.get("/api/admin/users", requireRoles(RoleName.ADMIN), asyncHandler(async (_req, res) => {
  const users = await prisma.user.findMany({
    orderBy: { name: "asc" },
    include: {
      roles: true,
      employee: true,
    },
  });

  res.json({ users: users.map(publicUser) });
}));

app.patch("/api/admin/users/:id/eligibility", requireRoles(RoleName.ADMIN), asyncHandler(async (req, res) => {
  const data = eligibilitySchema.parse(req.body);
  const user = await prisma.user.findUnique({
    where: { id: routeParam(req, "id") },
    include: { employee: true },
  });

  if (!user?.employee) {
    return res.status(404).json({ message: "Employee record not found for this user." });
  }

  await prisma.employee.update({
    where: { id: user.employee.id },
    data: { eligible: data.eligible },
  });

  const updated = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    include: { roles: true, employee: true },
  });

  await audit(req, {
    action: "EMPLOYEE_ELIGIBILITY_UPDATED",
    objectType: "Employee",
    objectId: user.employee.id,
    metadata: {
      userId: user.id,
      eligible: data.eligible,
      requirement: "SI-03",
    },
  });

  res.json({ user: publicUser(updated) });
}));

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof ZodError) {
    return res.status(400).json({
      message: "Validation failed.",
      issues: error.issues,
    });
  }

  if (error instanceof multer.MulterError) {
    return res.status(400).json({ message: error.message });
  }

  if (error instanceof Error) {
    return res.status(500).json({ message: error.message });
  }

  return res.status(500).json({ message: "Unexpected server error." });
});

export { app };
