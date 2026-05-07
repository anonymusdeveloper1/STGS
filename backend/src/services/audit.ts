import type { Prisma } from "@prisma/client";
import type { Request } from "express";
import { prisma } from "../prisma.js";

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

  await prisma.auditLog.create({
    data: {
      userId: req.user?.id,
      userRole: primaryRole,
      action: input.action,
      objectType: input.objectType,
      objectId: input.objectId,
      result: input.result ?? "SUCCESS",
      metadata: input.metadata,
    },
  });
}
