import { RoleName } from "@prisma/client";
import { prisma } from "../prisma.js";

export async function notifyUser(input: {
  recipientId?: string;
  applicationId?: string;
  type: string;
  subject: string;
  message: string;
}) {
  const notification = await prisma.notification.create({
    data: input,
  });

  console.log(`[notification:${input.type}] ${input.subject} -> ${input.recipientId ?? "system"}`);
  return notification;
}

export async function notifyRole(role: RoleName, input: {
  applicationId?: string;
  type: string;
  subject: string;
  message: string;
}) {
  const users = await prisma.user.findMany({
    where: {
      active: true,
      roles: {
        some: { name: role },
      },
    },
  });

  await Promise.all(
    users.map((user) =>
      notifyUser({
        ...input,
        recipientId: user.id,
      }),
    ),
  );
}
