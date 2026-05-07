import { PrismaClient, type ApplicationStatus, type Prisma } from "@prisma/client";

type Database = PrismaClient | Prisma.TransactionClient;

export async function setApplicationStatus(
  db: Database,
  input: {
    applicationId: string;
    status: ApplicationStatus;
    changedById?: string;
    note?: string;
  },
) {
  await db.grantApplication.update({
    where: { id: input.applicationId },
    data: { status: input.status },
  });

  await db.statusHistory.create({
    data: {
      applicationId: input.applicationId,
      status: input.status,
      changedById: input.changedById,
      note: input.note,
    },
  });
}
