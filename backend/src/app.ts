import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import multer from "multer";
import { z, ZodError } from "zod";
import {
  ApplicationStatus,
  DecisionOutcome,
  DocumentType,
  ExpenseReportStatus,
  RoleName,
} from "@prisma/client";
import { config } from "./config.js";
import { prisma } from "./prisma.js";
import { authenticate, hasRole, requireRoles } from "./middleware/auth.js";
import { audit } from "./services/audit.js";
import { notifyRole, notifyUser } from "./services/notifications.js";
import { calculateSettlement } from "./services/settlement.js";
import { setApplicationStatus } from "./services/status.js";

fs.mkdirSync(config.uploadDir, { recursive: true });

const app = express();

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

const applicationSchema = z.object({
  conferenceTitle: z.string().min(3),
  destinationCity: z.string().min(2),
  destinationCountry: z.string().min(2),
  travelStartDate: z.coerce.date(),
  travelEndDate: z.coerce.date(),
  purpose: z.string().min(10),
  estimatedCost: z.coerce.number().int().positive(),
  requestedAmount: z.coerce.number().int().positive(),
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
    category: z.string().min(2),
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

function asyncHandler(handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function publicUser(user: {
  id: string;
  email: string;
  name: string;
  roles: { name: RoleName }[];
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
        },
      },
      paymentConfirmations: true,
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

  const token = jwt.sign({ sub: user.id }, config.jwtSecret, { expiresIn: "8h" });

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
        },
      },
      paymentConfirmations: true,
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

  const editableStatuses: ApplicationStatus[] = [ApplicationStatus.DRAFT, ApplicationStatus.REFUSED];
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

app.post("/api/applications/:id/documents", upload.single("file"), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  if (!req.file) {
    return res.status(400).json({ message: "A file is required." });
  }

  const type = z.nativeEnum(DocumentType).parse(req.body.type);
  const user = requireUser(req);

  if (application.applicantId !== user.employeeId && !hasRole(req, RoleName.ADMIN) && !hasRole(req, RoleName.FINANCE)) {
    return res.status(403).json({ message: "You cannot upload documents for this application." });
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

app.post("/api/applications/:id/submit", requireRoles(RoleName.APPLICANT), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  if (application.applicantId !== req.user?.employeeId) {
    return res.status(403).json({ message: "Only the owner can submit this application." });
  }

  const existingTypes = new Set(application.documents.map((document) => document.type));
  const missing = requiredSubmissionDocuments.filter((type) => !existingTypes.has(type));
  if (missing.length > 0) {
    return res.status(400).json({
      message: "Missing required documents.",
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
  if (!existingTypes.has(DocumentType.TRAVEL_ORDER)) {
    return res.status(400).json({ message: "Travel Order document is required before approval." });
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

  const advanceStatuses: ApplicationStatus[] = [ApplicationStatus.APPROVED, ApplicationStatus.ADVANCE_RECORDED];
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

app.post("/api/applications/:id/expense-report", requireRoles(RoleName.APPLICANT), asyncHandler(async (req, res) => {
  const application = await requireApplicationAccess(req, res);
  if (!application) return;

  if (application.applicantId !== req.user?.employeeId) {
    return res.status(403).json({ message: "Only the owner can submit the expense report." });
  }

  const expenseReportStatuses: ApplicationStatus[] = [ApplicationStatus.APPROVED, ApplicationStatus.ADVANCE_RECORDED];
  if (!expenseReportStatuses.includes(application.status)) {
    return res.status(409).json({ message: "Expense reports can only be submitted after approval or advance recording." });
  }

  const existingTypes = new Set(application.documents.map((document) => document.type));
  if (!existingTypes.has(DocumentType.PROOF_OF_ATTENDANCE)) {
    return res.status(400).json({ message: "Proof of attendance document is required for expense report submission." });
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
  });

  const updatedReport = await prisma.expenseReport.findUnique({
    where: { id: report.id },
    include: { items: true, settlement: true },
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

app.get("/api/audit-logs", requireRoles(RoleName.ADMIN), asyncHandler(async (_req, res) => {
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
