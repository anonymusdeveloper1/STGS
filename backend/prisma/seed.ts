import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

const demoPassword = "password123";
const roleNames = ["APPLICANT", "REVIEWER", "FINANCE", "ADMIN"] as const;
type RoleNameValue = (typeof roleNames)[number];

const requirementRegister = [
  ["UI-01", "Applicant application UI", "Applicants can create and track travel grant applications.", 1, "SRS Final", "G2", "UC1"],
  ["UI-02", "Expense report UI", "Applicants can submit expense reports and required post-travel evidence.", 1, "SRS Final", "G5", "UC4"],
  ["UI-03", "Role dashboards", "Applicants, reviewers, finance staff, and administrators have role-specific dashboards.", 2, "SRS Final", "G8", "UC2"],
  ["UI-04", "Role visibility", "The interface shows only actions permitted for the current role.", 1, "SRS Final", "G8", "UC7"],
  ["UI-05", "Status timeline", "Applications show workflow progress from draft to closure.", 2, "SRS Final", "G9", "UC1"],
  ["UI-06", "Document checklist", "Applications and expense reports show required, missing, and uploaded documents.", 2, "SRS Final", "G2", "UC1"],
  ["UI-07", "Error prevention prompts", "Users are warned about missing documents or invalid data before submission.", 2, "SRS Final", "G2", "UC1"],
  ["SI-01", "Email notifications", "The system sends submission, decision, settlement, and payment notifications by email.", 1, "SRS Final", "G9", "UC6"],
  ["SI-02", "Settlement export", "Settlement data can be exported in a common accounting format.", 2, "SRS Final", "G6", "UC5"],
  ["SI-03", "Employee eligibility", "The system supports maintenance of employee eligibility data.", 1, "SRS Final", "G1", "UC7"],
  ["SI-04", "Local document storage", "Uploaded documents are stored on local institutional infrastructure.", 1, "SRS Final", "G2", "UC1"],
  ["SI-05", "Bulk document download", "Approved application documents can be downloaded in bulk for audit.", 2, "SRS Final", "G9", "UC6"],
  ["SI-06", "Notification log", "The system keeps a searchable log of generated notifications.", 2, "SRS Final", "G9", "UC6"],
  ["CI-02", "PDF and image documents", "The system supports upload and download of PDF and image files.", 1, "SRS Final", "G2", "UC1"],
  ["CI-04", "Upload size limit", "Uploads larger than 10 MB are rejected.", 2, "SRS Final", "G2", "UC1"],
  ["FR-01", "Application submission", "Eligible applicants can submit grant applications.", 1, "SRS Final", "G2", "UC1"],
  ["FR-02", "Administrative notification", "Dean, scientific council, HR, and the applicant are notified on submission.", 1, "SRS Final", "G9", "UC6"],
  ["FR-03", "Review decision", "Reviewers can approve or refuse submitted applications.", 1, "SRS Final", "G3", "UC2"],
  ["FR-04", "Decision reason", "Each approval or refusal stores decision maker, date, and reason.", 1, "SRS Final", "G3", "UC2"],
  ["FR-05", "Advance recording", "Finance can record advance payment details for approved applications.", 1, "SRS Final", "G4", "UC3"],
  ["FR-06", "Payment confirmation", "Finance can record final payment confirmation.", 1, "SRS Final", "G5", "UC3"],
  ["FR-07", "Expense report submission", "Applicants can submit post-travel expense reports within the working-day deadline.", 1, "SRS Final", "G5", "UC4"],
  ["FR-08", "Settlement calculation", "The system compares advance amount and verified expenses.", 1, "SRS Final", "G6", "UC5"],
  ["FR-09", "Settlement result", "The system determines reimbursement, repayment, or no balance.", 1, "SRS Final", "G6", "UC5"],
  ["FR-10", "Missing document notification", "Applicants are notified about missing or invalid documents.", 2, "SRS Final", "G2", "UC1"],
  ["FR-12", "Eligible employees only", "Only eligible employees can submit grant applications.", 1, "SRS Final", "G1", "UC1"],
  ["FR-13", "Required documents before approval", "Applications cannot be approved without mandatory supporting documents.", 1, "SRS Final", "G2", "UC2"],
  ["FR-14", "Expense evidence required", "Expense reports require receipts and proof of attendance.", 1, "SRS Final", "G5", "UC4"],
  ["FR-15", "Legal expense categories", "Expense items are limited to accepted institutional categories pending final formulas.", 1, "SRS Final", "G6", "UC5"],
  ["FR-16", "Annual budget enforcement", "Approvals cannot exceed the configured annual budget.", 1, "SRS Final", "G4", "UC2"],
  ["FR-17", "Deadline exceptions", "Late expense reports require an approved authorized exception.", 2, "SRS Final", "G7", "UC4"],
  ["SEC-01", "Authentication", "Users authenticate before accessing protected STGS functions.", 1, "SRS Final", "G8", "UC7"],
  ["SEC-02", "RBAC", "Role-based access control protects applicant, reviewer, finance, and admin actions.", 1, "SRS Final", "G8", "UC7"],
  ["SEC-04", "Failed login audit", "Failed login attempts are logged.", 2, "SRS Final", "G8", "UC7"],
  ["SEC-07", "Session timeout", "Authenticated sessions expire after a configured timeout.", 2, "SRS Final", "G8", "UC7"],
  ["REL-02", "Validation before submit", "Required fields and documents are validated before application or expense submission.", 1, "SRS Final", "G2", "UC1"],
  ["REL-03", "Document integrity", "Uploaded documents stay linked to their original applications.", 1, "SRS Final", "G9", "UC6"],
  ["REL-05", "Save drafts", "Applicants can save application drafts before final submission.", 2, "SRS Final", "G2", "UC1"],
  ["PORT-03", "Common document formats", "Supporting documents use common PDF and image file formats.", 1, "SRS Final", "G2", "UC1"],
  ["PORT-04", "Common export formats", "Settlement/reporting data can be exported as a common file format.", 2, "SRS Final", "G6", "UC5"],
  ["AUD-01", "Important action log", "Important user actions are recorded in an audit log.", 1, "SRS Final", "G9", "UC6"],
  ["AUD-02", "Audit entry fields", "Audit entries include user, role, action, object, timestamp, and result.", 1, "SRS Final", "G9", "UC6"],
  ["AUD-03", "Status history", "Applications and expense reports keep a history of status changes.", 1, "SRS Final", "G9", "UC6"],
  ["AUD-04", "Linked records", "Applications, documents, decisions, reports, settlements, and payments remain linked.", 1, "SRS Final", "G9", "UC6"],
  ["AUD-05", "Traceability identifiers", "Audit metadata and requirement register preserve goal/use-case/requirement identifiers.", 1, "SRS Final", "G9", "UC6"],
  ["AUD-06", "Immutable audit records", "Ordinary users cannot modify or delete audit records.", 1, "SRS Final", "G9", "UC7"],
  ["AUD-07", "Reviewer audit access", "Administrators and reviewers can view audit logs.", 2, "SRS Final", "G9", "UC7"],
  ["AUD-08", "Requirement register", "The system maintains a requirements register for traceability.", 2, "SRS Final", "G9", "UC7"],
] as const;

async function upsertUser(input: {
  email: string;
  name: string;
  roles: RoleNameValue[];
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
  for (const name of roleNames) {
    await prisma.role.upsert({
      where: { name },
      update: {},
      create: { name },
    });
  }

  await upsertUser({
    email: "applicant@stgs.local",
    name: "Demo Applicant",
    roles: ["APPLICANT"],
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
    roles: ["REVIEWER"],
  });

  await upsertUser({
    email: "finance@stgs.local",
    name: "Demo Finance",
    roles: ["FINANCE"],
  });

  await upsertUser({
    email: "admin@stgs.local",
    name: "Demo Admin",
    roles: ["ADMIN", "REVIEWER", "FINANCE"],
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

  for (const [id, name, description, priority, source, relatedGoal, relatedUseCase] of requirementRegister) {
    await prisma.requirementRegister.upsert({
      where: { id },
      update: {
        name,
        description,
        priority,
        source,
        relatedGoal,
        relatedUseCase,
        status: "Implemented in prototype",
        comments: "Seeded from SRS Final traceability register.",
      },
      create: {
        id,
        name,
        description,
        priority,
        source,
        relatedGoal,
        relatedUseCase,
        status: "Implemented in prototype",
        comments: "Seeded from SRS Final traceability register.",
      },
    });
  }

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
