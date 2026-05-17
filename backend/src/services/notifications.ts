import type { RoleName } from "@prisma/client";
import nodemailer, { type Transporter } from "nodemailer";
import { config } from "../config.js";
import { prisma } from "../prisma.js";

let transporter: Transporter | null | undefined;

function emailTransporter() {
  if (transporter !== undefined) {
    return transporter;
  }

  if (!config.smtp.host) {
    transporter = null;
    return transporter;
  }

  transporter = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: config.smtp.user
      ? {
        user: config.smtp.user,
        pass: config.smtp.pass,
      }
      : undefined,
  });

  return transporter;
}

async function sendEmail(input: { to?: string; subject: string; message: string; type: string }) {
  if (!input.to) {
    console.log(`[email:${input.type}] skipped; no recipient email`);
    return;
  }

  const transport = emailTransporter();
  if (!transport) {
    console.log([
      `[email:${input.type}:local]`,
      `to=${input.to}`,
      `subject="${input.subject}"`,
      `message="${input.message}"`,
    ].join(" "));
    return;
  }

  await transport.sendMail({
    from: config.smtp.from,
    to: input.to,
    subject: input.subject,
    text: input.message,
  });
}

export async function notifyUser(input: {
  recipientId?: string;
  recipientEmail?: string;
  applicationId?: string;
  type: string;
  subject: string;
  message: string;
}) {
  const recipient = input.recipientId
    ? await prisma.user.findUnique({
      where: { id: input.recipientId },
      select: { email: true, name: true },
    })
    : null;

  const recipientEmail = input.recipientEmail ?? recipient?.email;

  let deliveryStatus = "LOGGED";
  let sentAt: Date | undefined;
  let errorMessage: string | undefined;
  try {
    await sendEmail({
      to: recipientEmail,
      subject: input.subject,
      message: input.message,
      type: input.type,
    });
    deliveryStatus = config.smtp.host ? "SENT" : "LOGGED";
    sentAt = new Date();
  } catch (error) {
    console.error(`[email:${input.type}:failed]`, error);
    deliveryStatus = "FAILED";
    errorMessage = error instanceof Error ? error.message : "Email send failed.";
  }

  const notification = await prisma.notification.create({
    data: {
      ...input,
      recipientEmail,
      deliveryStatus,
      sentAt,
      errorMessage,
    },
  });

  return notification;
}

export async function notifyEmailAddress(input: {
  recipientEmail: string;
  applicationId?: string;
  type: string;
  subject: string;
  message: string;
}) {
  return notifyUser(input);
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
