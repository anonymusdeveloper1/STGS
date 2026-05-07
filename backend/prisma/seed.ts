import { PrismaClient, RoleName } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

const demoPassword = "password123";

async function upsertUser(input: {
  email: string;
  name: string;
  roles: RoleName[];
  employee?: {
    employeeNumber: string;
    firstName: string;
    lastName: string;
    academicTitle: string;
    department: string;
    eligible: boolean;
  };
}) {
  const passwordHash = await bcrypt.hash(demoPassword, 10);

  const user = await prisma.user.upsert({
    where: { email: input.email },
    update: {
      name: input.name,
      passwordHash,
      active: true,
      roles: {
        set: [],
        connect: input.roles.map((name) => ({ name })),
      },
    },
    create: {
      email: input.email,
      name: input.name,
      passwordHash,
      roles: {
        connect: input.roles.map((name) => ({ name })),
      },
    },
  });

  if (input.employee) {
    await prisma.employee.upsert({
      where: { userId: user.id },
      update: input.employee,
      create: {
        ...input.employee,
        userId: user.id,
      },
    });
  }
}

async function main() {
  for (const name of Object.values(RoleName)) {
    await prisma.role.upsert({
      where: { name },
      update: {},
      create: { name },
    });
  }

  await upsertUser({
    email: "applicant@stgs.local",
    name: "Demo Applicant",
    roles: [RoleName.APPLICANT],
    employee: {
      employeeNumber: "EMP-001",
      firstName: "Demo",
      lastName: "Applicant",
      academicTitle: "Teaching Assistant",
      department: "Software Engineering",
      eligible: true,
    },
  });

  await upsertUser({
    email: "reviewer@stgs.local",
    name: "Demo Reviewer",
    roles: [RoleName.REVIEWER],
  });

  await upsertUser({
    email: "finance@stgs.local",
    name: "Demo Finance",
    roles: [RoleName.FINANCE],
  });

  await upsertUser({
    email: "admin@stgs.local",
    name: "Demo Admin",
    roles: [RoleName.ADMIN, RoleName.REVIEWER, RoleName.FINANCE],
  });

  const year = new Date().getFullYear();
  await prisma.budget.upsert({
    where: { year },
    update: {
      totalAmount: 100000,
    },
    create: {
      year,
      totalAmount: 100000,
    },
  });

  console.log("Seeded STGS demo data.");
  console.log("Demo password for all users:", demoPassword);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
