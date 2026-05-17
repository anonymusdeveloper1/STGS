import type { Prisma } from "@prisma/client";
import type { Request } from "express";
import { prisma } from "../prisma.js";

const traceabilityByAction: Record<string, { goals: string[]; useCases: string[]; requirements: string[] }> = {
  APPLICATION_SUBMITTED: {
    goals: ["G2", "G9"],
    useCases: ["UC1"],
    requirements: ["FR-01", "REL-02", "AUD-01", "AUD-02", "AUD-04", "AUD-05"],
  },
  DOCUMENT_UPLOADED: {
    goals: ["G2", "G9"],
    useCases: ["UC1", "UC4"],
    requirements: ["SI-04", "CI-02", "AUD-01", "AUD-02", "AUD-04"],
  },
  APPLICATION_APPROVED: {
    goals: ["G3", "G4", "G9"],
    useCases: ["UC2", "UC6"],
    requirements: ["FR-03", "FR-04", "FR-13", "FR-16", "AUD-01", "AUD-02", "AUD-03", "AUD-04"],
  },
  APPLICATION_REFUSED: {
    goals: ["G3", "G9"],
    useCases: ["UC2", "UC6"],
    requirements: ["FR-03", "FR-04", "FR-13", "AUD-01", "AUD-02", "AUD-03", "AUD-04"],
  },
  EXPENSE_REPORT_SUBMITTED: {
    goals: ["G5", "G7", "G9"],
    useCases: ["UC4"],
    requirements: ["FR-07", "REL-02", "AUD-01", "AUD-02", "AUD-03", "AUD-04"],
  },
  EXPENSE_REPORT_VERIFIED: {
    goals: ["G6", "G9"],
    useCases: ["UC5"],
    requirements: ["FR-08", "FR-09", "AUD-01", "AUD-02", "AUD-03", "AUD-04"],
  },
  SETTLEMENT_CALCULATED: {
    goals: ["G6", "G9"],
    useCases: ["UC5"],
    requirements: ["FR-08", "FR-09", "AUD-01", "AUD-02", "AUD-04"],
  },
  PAYMENT_CONFIRMED: {
    goals: ["G5", "G9"],
    useCases: ["UC3", "UC6"],
    requirements: ["FR-06", "AUD-01", "AUD-02", "AUD-04"],
  },
  SETTLEMENT_EXPORT_DOWNLOADED: {
    goals: ["G6"],
    useCases: ["UC5"],
    requirements: ["SI-02", "PORT-04", "PERF-04", "AUD-01", "AUD-02"],
  },
  EMPLOYEE_ELIGIBILITY_UPDATED: {
    goals: ["G1"],
    useCases: ["UC7"],
    requirements: ["SI-03", "FR-12", "AUD-01", "AUD-02"],
  },
  DEADLINE_EXCEPTION_GRANTED: {
    goals: ["G7"],
    useCases: ["UC4"],
    requirements: ["FR-17", "AUD-01", "AUD-02", "AUD-04"],
  },
};

export async function audit(
  req: Request,
  input: {
    action: string;
    objectType: string;
    objectId?: string;
    result?: string;
    metadata?: Prisma.InputJsonValue;
  },
) {
  const primaryRole = req.user?.roles[0] ?? "ANONYMOUS";
  const traceability = traceabilityByAction[input.action];
  const metadata = traceability
    ? {
      ...(input.metadata !== null && input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata) ? input.metadata : {}),
      traceability,
    }
    : input.metadata;

  await prisma.auditLog.create({
    data: {
      userId: req.user?.id,
      userRole: primaryRole,
      action: input.action,
      objectType: input.objectType,
      objectId: input.objectId,
      result: input.result ?? "SUCCESS",
      metadata,
    },
  });
}
