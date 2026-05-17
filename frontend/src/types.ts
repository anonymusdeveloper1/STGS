export type RoleName = "APPLICANT" | "REVIEWER" | "FINANCE" | "ADMIN";

export type ApplicationStatus =
  | "DRAFT"
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "APPROVED"
  | "REFUSED"
  | "ADVANCE_RECORDED"
  | "EXPENSE_REPORT_SUBMITTED"
  | "EXPENSE_VERIFIED"
  | "SETTLEMENT_CALCULATED"
  | "PAYMENT_CONFIRMED"
  | "CLOSED";

export type DocumentType =
  | "TRAVEL_ORDER"
  | "INVITATION"
  | "CONFERENCE_INFO"
  | "COST_ESTIMATE"
  | "RECEIPT"
  | "PROOF_OF_ATTENDANCE"
  | "OTHER";

export type SettlementType = "REIMBURSEMENT" | "REPAYMENT" | "NONE";

export type User = {
  id: string;
  email: string;
  name: string;
  roles: RoleName[];
  employeeId?: string;
  eligibleEmployee: boolean;
};

export type ApplicationDocument = {
  id: string;
  type: DocumentType;
  originalName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
};

export type StatusHistory = {
  id: string;
  status: ApplicationStatus;
  note?: string;
  createdAt: string;
};

export type ExpenseReportStatusHistory = {
  id: string;
  status: "SUBMITTED" | "VERIFIED";
  note?: string;
  createdAt: string;
};

export type DeadlineException = {
  id: string;
  applicationId: string;
  expenseReportId?: string | null;
  justification: string;
  grantedByRole: string;
  createdAt: string;
};

export type ApplicationDecision = {
  id: string;
  outcome: "APPROVED" | "REFUSED";
  reason: string;
  decidedAt: string;
  decisionMaker?: {
    id: string;
    name: string;
    email: string;
  };
};

export type AdvancePayment = {
  id: string;
  amount: number;
  method: string;
  reference: string;
  paidAt: string;
};

export type ExpenseItem = {
  id: string;
  category: string;
  description: string;
  amount: number;
  verifiedAmount?: number | null;
};

export type Settlement = {
  id: string;
  advanceAmount: number;
  verifiedExpenseAmount: number;
  type: SettlementType;
  amount: number;
  createdAt: string;
};

export type ExpenseReport = {
  id: string;
  summary: string;
  status: "SUBMITTED" | "VERIFIED";
  submittedAt: string;
  verifiedAt?: string | null;
  items: ExpenseItem[];
  settlement?: Settlement | null;
  statusHistory?: ExpenseReportStatusHistory[];
  deadlineExceptions?: DeadlineException[];
};

export type GrantApplication = {
  id: string;
  applicantId: string;
  conferenceTitle: string;
  destinationCity: string;
  destinationCountry: string;
  travelStartDate: string;
  travelEndDate: string;
  purpose: string;
  estimatedCost: number;
  requestedAmount: number;
  status: ApplicationStatus;
  submittedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  applicant?: {
    firstName: string;
    lastName: string;
    academicTitle: string;
    department: string;
    user: {
      id: string;
      name: string;
      email: string;
    };
  };
  documents: ApplicationDocument[];
  decisions?: ApplicationDecision[];
  statusHistory?: StatusHistory[];
  advancePayment?: AdvancePayment | null;
  expenseReport?: ExpenseReport | null;
  deadlineExceptions?: DeadlineException[];
  paymentConfirmations?: Array<{
    id: string;
    settlementId?: string | null;
    method: string;
    reference: string;
    confirmedAt: string;
  }>;
};

export type Budget = {
  id: string;
  year: number;
  totalAmount: number;
  reservedAmount: number;
  spentAmount: number;
  availableAmount: number;
};

export type Notification = {
  id: string;
  recipientEmail?: string | null;
  type: string;
  subject: string;
  message: string;
  deliveryStatus?: string;
  createdAt: string;
  sentAt?: string | null;
  errorMessage?: string | null;
};

export type AuditLog = {
  id: string;
  userRole: string;
  action: string;
  objectType: string;
  objectId?: string;
  result: string;
  metadata?: {
    traceability?: {
      goals?: string[];
      useCases?: string[];
      requirements?: string[];
    };
  } | null;
  createdAt: string;
  user?: {
    id: string;
    email: string;
    name: string;
  } | null;
};

export type RequirementRegister = {
  id: string;
  name: string;
  description: string;
  priority: number;
  source: string;
  relatedGoal?: string | null;
  relatedUseCase?: string | null;
  status: string;
  comments?: string | null;
  updatedAt: string;
};
