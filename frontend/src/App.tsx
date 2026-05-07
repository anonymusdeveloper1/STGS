import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  BrowserRouter,
  Link,
  Navigate,
  Outlet,
  Route,
  Routes,
  useNavigate,
  useParams,
} from "react-router-dom";
import {
  Bell,
  CheckCircle,
  ClipboardCheck,
  FileText,
  History,
  LayoutDashboard,
  LogOut,
  Plane,
  Plus,
  Save,
  ShieldCheck,
  Upload,
  Users,
  Wallet,
  XCircle,
} from "lucide-react";
import { api, ApiError, clearToken, getToken, setToken } from "./api";
import type {
  ApplicationStatus,
  DocumentType,
  GrantApplication,
  Notification,
  RoleName,
  User,
} from "./types";
import "./App.css";

const documentTypes: DocumentType[] = [
  "INVITATION",
  "CONFERENCE_INFO",
  "COST_ESTIMATE",
  "TRAVEL_ORDER",
  "RECEIPT",
  "PROOF_OF_ATTENDANCE",
  "OTHER",
];

const requiredSubmissionDocuments: DocumentType[] = ["INVITATION", "CONFERENCE_INFO", "COST_ESTIMATE"];
const requiredApprovalDocuments: DocumentType[] = ["TRAVEL_ORDER"];
const requiredExpenseDocuments: DocumentType[] = ["PROOF_OF_ATTENDANCE"];

const statusLabels: Record<ApplicationStatus, string> = {
  DRAFT: "Draft",
  SUBMITTED: "Submitted",
  UNDER_REVIEW: "Under review",
  APPROVED: "Approved",
  REFUSED: "Refused",
  ADVANCE_RECORDED: "Advance recorded",
  EXPENSE_REPORT_SUBMITTED: "Expense submitted",
  EXPENSE_VERIFIED: "Expenses verified",
  SETTLEMENT_CALCULATED: "Settlement calculated",
  PAYMENT_CONFIRMED: "Payment confirmed",
  CLOSED: "Closed",
};

const demoUsers = [
  { label: "Applicant", email: "applicant@stgs.local" },
  { label: "Reviewer", email: "reviewer@stgs.local" },
  { label: "Finance", email: "finance@stgs.local" },
  { label: "Admin", email: "admin@stgs.local" },
];

function hasRole(user: User | null, ...roles: RoleName[]) {
  return roles.some((role) => user?.roles.includes(role));
}

function formatMoney(value?: number | null) {
  return `${value ?? 0} denars`;
}

function formatDate(value?: string | null) {
  if (!value) return "-";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

function todayInput() {
  return new Date().toISOString().slice(0, 10);
}

function readError(error: unknown) {
  if (error instanceof ApiError) {
    const details = error.details as { missingDocuments?: string[]; issues?: Array<{ message: string }> };
    if (details?.missingDocuments?.length) {
      return `${error.message} Missing: ${details.missingDocuments.join(", ")}`;
    }
    if (details?.issues?.length) {
      return `${error.message} ${details.issues.map((issue) => issue.message).join(" ")}`;
    }
    return error.message;
  }

  if (error instanceof Error) return error.message;
  return "Unexpected error.";
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);

  useEffect(() => {
    if (!getToken()) {
      setBooting(false);
      return;
    }

    api.me()
      .then(({ user }) => setUser(user))
      .catch(() => clearToken())
      .finally(() => setBooting(false));
  }, []);

  const logout = useCallback(() => {
    clearToken();
    setUser(null);
  }, []);

  if (booting) {
    return <div className="boot">Loading STGS...</div>;
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage onLogin={setUser} />} />
        <Route element={<RequireAuth user={user} />}>
          <Route element={<Shell user={user} onLogout={logout} />}>
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<DashboardPage user={user} />} />
            <Route path="/applications/new" element={<NewApplicationPage />} />
            <Route path="/applications/:id" element={<ApplicationDetailPage user={user} />} />
            <Route path="/reviewer" element={<QueuePage user={user} mode="reviewer" />} />
            <Route path="/finance" element={<QueuePage user={user} mode="finance" />} />
            <Route path="/admin" element={<AdminPage user={user} />} />
            <Route path="/audit" element={<AuditPage user={user} />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to={user ? "/dashboard" : "/login"} replace />} />
      </Routes>
    </BrowserRouter>
  );
}

function RequireAuth({ user }: { user: User | null }) {
  if (!user) return <Navigate to="/login" replace />;
  return <Outlet />;
}

function Shell({ user, onLogout }: { user: User | null; onLogout: () => void }) {
  const navItems = [
    { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard, show: true },
    { to: "/applications/new", label: "New application", icon: Plus, show: hasRole(user, "APPLICANT") },
    { to: "/reviewer", label: "Review", icon: ClipboardCheck, show: hasRole(user, "REVIEWER", "ADMIN") },
    { to: "/finance", label: "Finance", icon: Wallet, show: hasRole(user, "FINANCE", "ADMIN") },
    { to: "/admin", label: "Admin", icon: Users, show: hasRole(user, "ADMIN") },
    { to: "/audit", label: "Audit", icon: History, show: hasRole(user, "ADMIN") },
  ];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <Plane size={24} />
          <div>
            <strong>STGS</strong>
            <span>FINKI travel grants</span>
          </div>
        </div>

        <nav>
          {navItems.filter((item) => item.show).map((item) => {
            const Icon = item.icon;
            return (
              <Link key={item.to} to={item.to}>
                <Icon size={18} />
                {item.label}
              </Link>
            );
          })}
        </nav>
      </aside>

      <main>
        <header className="topbar">
          <div>
            <span className="eyebrow">{user?.roles.join(" / ")}</span>
            <h1>{user?.name}</h1>
          </div>
          <button className="icon-button" onClick={onLogout} type="button" title="Log out">
            <LogOut size={18} />
          </button>
        </header>
        <Outlet />
      </main>
    </div>
  );
}

function LoginPage({ onLogin }: { onLogin: (user: User) => void }) {
  const [email, setEmail] = useState("applicant@stgs.local");
  const [password, setPassword] = useState("password123");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const result = await api.login(email, password);
      setToken(result.token);
      onLogin(result.user);
      navigate("/dashboard");
    } catch (error) {
      setError(readError(error));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-screen">
      <section className="login-panel">
        <div className="brand login-brand">
          <Plane size={28} />
          <div>
            <strong>STGS</strong>
            <span>Scientific Travel Grant System</span>
          </div>
        </div>

        <form onSubmit={submit} className="form-grid">
          <label>
            Email
            <input value={email} onChange={(event) => setEmail(event.target.value)} type="email" />
          </label>
          <label>
            Password
            <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="primary-button" disabled={loading} type="submit">
            <ShieldCheck size={18} />
            {loading ? "Signing in..." : "Sign in"}
          </button>
        </form>

        <div className="demo-grid">
          {demoUsers.map((demo) => (
            <button key={demo.email} type="button" onClick={() => setEmail(demo.email)}>
              {demo.label}
              <span>{demo.email}</span>
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}

function useApplications() {
  const [applications, setApplications] = useState<GrantApplication[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api.listApplications();
      setApplications(result.applications);
    } catch (error) {
      setError(readError(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { applications, loading, error, reload: load };
}

function DashboardPage({ user }: { user: User | null }) {
  const { applications, loading, error } = useApplications();
  const [budget, setBudget] = useState<{ totalAmount: number; availableAmount: number; reservedAmount: number } | null>(null);
  const [notifications, setNotifications] = useState<Notification[]>([]);

  useEffect(() => {
    api.currentBudget().then(({ budget }) => setBudget(budget)).catch(() => undefined);
    api.notifications().then(({ notifications }) => setNotifications(notifications.slice(0, 4))).catch(() => undefined);
  }, []);

  const myApplications = hasRole(user, "APPLICANT")
    ? applications.filter((application) => application.applicantId === user?.employeeId)
    : applications;

  const submitted = applications.filter((application) => application.status === "SUBMITTED").length;
  const financeReady = applications.filter((application) =>
    ["APPROVED", "ADVANCE_RECORDED", "EXPENSE_REPORT_SUBMITTED", "EXPENSE_VERIFIED"].includes(application.status),
  ).length;

  return (
    <section className="page-grid">
      <div className="metrics">
        <Metric label="Applications" value={myApplications.length} icon={FileText} />
        <Metric label="Pending review" value={submitted} icon={ClipboardCheck} />
        <Metric label="Finance queue" value={financeReady} icon={Wallet} />
        <Metric label="Budget available" value={budget ? formatMoney(budget.availableAmount) : "-"} icon={ShieldCheck} />
      </div>

      {error && <p className="error">{error}</p>}
      {loading ? <p>Loading applications...</p> : <ApplicationTable applications={myApplications} />}

      <section className="panel">
        <div className="panel-title">
          <Bell size={18} />
          <h2>Notifications</h2>
        </div>
        <div className="list-stack">
          {notifications.length === 0 && <p className="muted">No notifications yet.</p>}
          {notifications.map((notification) => (
            <div key={notification.id} className="list-row">
              <div>
                <strong>{notification.subject}</strong>
                <span>{notification.message}</span>
              </div>
              <time>{formatDate(notification.createdAt)}</time>
            </div>
          ))}
        </div>
      </section>
    </section>
  );
}

function Metric({ label, value, icon: Icon }: { label: string; value: string | number; icon: typeof FileText }) {
  return (
    <div className="metric">
      <Icon size={20} />
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function ApplicationTable({ applications }: { applications: GrantApplication[] }) {
  if (applications.length === 0) {
    return <section className="panel"><p className="muted">No applications found.</p></section>;
  }

  return (
    <section className="panel table-panel">
      <table>
        <thead>
          <tr>
            <th>Conference</th>
            <th>Applicant</th>
            <th>Status</th>
            <th>Requested</th>
            <th>Travel</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {applications.map((application) => (
            <tr key={application.id}>
              <td>{application.conferenceTitle}</td>
              <td>{application.applicant?.user.name ?? "Applicant"}</td>
              <td><StatusBadge status={application.status} /></td>
              <td>{formatMoney(application.requestedAmount)}</td>
              <td>{formatDate(application.travelStartDate)}</td>
              <td><Link className="text-link" to={`/applications/${application.id}`}>Open</Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function StatusBadge({ status }: { status: ApplicationStatus }) {
  return <span className={`status status-${status.toLowerCase().replaceAll("_", "-")}`}>{statusLabels[status]}</span>;
}

function NewApplicationPage() {
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState({
    conferenceTitle: "",
    destinationCity: "",
    destinationCountry: "",
    travelStartDate: todayInput(),
    travelEndDate: todayInput(),
    purpose: "",
    estimatedCost: 0,
    requestedAmount: 0,
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const result = await api.createApplication(form);
      navigate(`/applications/${result.application.id}`);
    } catch (error) {
      setError(readError(error));
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="panel narrow-panel">
      <div className="panel-title">
        <Plus size={18} />
        <h2>New Grant Application</h2>
      </div>
      <form onSubmit={submit} className="form-grid two-cols">
        <label>
          Conference title
          <input value={form.conferenceTitle} onChange={(event) => setForm({ ...form, conferenceTitle: event.target.value })} />
        </label>
        <label>
          Destination city
          <input value={form.destinationCity} onChange={(event) => setForm({ ...form, destinationCity: event.target.value })} />
        </label>
        <label>
          Destination country
          <input value={form.destinationCountry} onChange={(event) => setForm({ ...form, destinationCountry: event.target.value })} />
        </label>
        <label>
          Travel start
          <input type="date" value={form.travelStartDate} onChange={(event) => setForm({ ...form, travelStartDate: event.target.value })} />
        </label>
        <label>
          Travel end
          <input type="date" value={form.travelEndDate} onChange={(event) => setForm({ ...form, travelEndDate: event.target.value })} />
        </label>
        <label>
          Estimated cost
          <input type="number" value={form.estimatedCost} onChange={(event) => setForm({ ...form, estimatedCost: Number(event.target.value) })} />
        </label>
        <label>
          Requested amount
          <input type="number" value={form.requestedAmount} onChange={(event) => setForm({ ...form, requestedAmount: Number(event.target.value) })} />
        </label>
        <label className="full-span">
          Purpose
          <textarea value={form.purpose} onChange={(event) => setForm({ ...form, purpose: event.target.value })} rows={4} />
        </label>
        {error && <p className="error full-span">{error}</p>}
        <button className="primary-button full-span" disabled={loading} type="submit">
          <Save size={18} />
          {loading ? "Saving..." : "Save draft"}
        </button>
      </form>
    </section>
  );
}

function ApplicationDetailPage({ user }: { user: User | null }) {
  const { id } = useParams();
  const [application, setApplication] = useState<GrantApplication | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    if (!id) return;
    setError("");
    try {
      const result = await api.getApplication(id);
      setApplication(result.application);
    } catch (error) {
      setError(readError(error));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAction(action: () => Promise<unknown>, success: string) {
    setError("");
    setMessage("");
    try {
      await action();
      setMessage(success);
      await load();
    } catch (error) {
      setError(readError(error));
    }
  }

  if (!application) {
    return <section className="panel">{error ? <p className="error">{error}</p> : <p>Loading application...</p>}</section>;
  }

  const isOwner = application.applicantId === user?.employeeId;

  return (
    <section className="page-grid">
      <section className="panel">
        <div className="detail-header">
          <div>
            <span className="eyebrow">{application.destinationCity}, {application.destinationCountry}</span>
            <h2>{application.conferenceTitle}</h2>
          </div>
          <StatusBadge status={application.status} />
        </div>
        <div className="detail-grid">
          <Detail label="Applicant" value={application.applicant?.user.name ?? "Applicant"} />
          <Detail label="Travel period" value={`${formatDate(application.travelStartDate)} - ${formatDate(application.travelEndDate)}`} />
          <Detail label="Estimated cost" value={formatMoney(application.estimatedCost)} />
          <Detail label="Requested amount" value={formatMoney(application.requestedAmount)} />
        </div>
        <p className="purpose">{application.purpose}</p>
        {message && <p className="success">{message}</p>}
        {error && <p className="error">{error}</p>}
      </section>

      <Checklist application={application} />
      <DocumentUpload applicationId={application.id} onDone={() => runAction(load, "Document uploaded.")} />
      <Timeline application={application} />

      {isOwner && ["DRAFT", "REFUSED"].includes(application.status) && (
        <section className="panel">
          <div className="panel-title">
            <CheckCircle size={18} />
            <h2>Submit Application</h2>
          </div>
          <button className="primary-button" type="button" onClick={() => runAction(() => api.submitApplication(application.id), "Application submitted.")}>
            Submit for review
          </button>
        </section>
      )}

      {hasRole(user, "REVIEWER", "ADMIN") && ["SUBMITTED", "UNDER_REVIEW"].includes(application.status) && (
        <DecisionPanel application={application} onAction={runAction} />
      )}

      {hasRole(user, "FINANCE", "ADMIN") && ["APPROVED", "ADVANCE_RECORDED"].includes(application.status) && (
        <AdvancePanel application={application} onAction={runAction} />
      )}

      {isOwner && ["APPROVED", "ADVANCE_RECORDED"].includes(application.status) && (
        <ExpenseReportPanel application={application} onAction={runAction} />
      )}

      {hasRole(user, "FINANCE", "ADMIN") && application.expenseReport && (
        <SettlementPanel application={application} onAction={runAction} />
      )}
    </section>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="detail">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function Checklist({ application }: { application: GrantApplication }) {
  const uploaded = new Set(application.documents.map((document) => document.type));
  const rows = [
    ...requiredSubmissionDocuments.map((type) => ({ type, phase: "Submission" })),
    ...requiredApprovalDocuments.map((type) => ({ type, phase: "Approval" })),
    ...requiredExpenseDocuments.map((type) => ({ type, phase: "Expense report" })),
  ];

  return (
    <section className="panel">
      <div className="panel-title">
        <ClipboardCheck size={18} />
        <h2>Document Checklist</h2>
      </div>
      <div className="checklist">
        {rows.map((row) => (
          <div key={`${row.phase}-${row.type}`} className="check-row">
            {uploaded.has(row.type) ? <CheckCircle size={18} /> : <XCircle size={18} />}
            <div>
              <strong>{row.type.replaceAll("_", " ")}</strong>
              <span>{row.phase}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function DocumentUpload({ applicationId, onDone }: { applicationId: string; onDone: () => void }) {
  const [type, setType] = useState<DocumentType>("INVITATION");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    setBusy(true);
    const formData = new FormData();
    formData.append("type", type);
    formData.append("file", file);
    try {
      setError("");
      await api.uploadDocument(applicationId, formData);
      setFile(null);
      onDone();
    } catch (error) {
      setError(readError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-title">
        <Upload size={18} />
        <h2>Upload Document</h2>
      </div>
      <form className="form-grid" onSubmit={submit}>
        <label>
          Type
          <select value={type} onChange={(event) => setType(event.target.value as DocumentType)}>
            {documentTypes.map((item) => (
              <option key={item} value={item}>{item.replaceAll("_", " ")}</option>
            ))}
          </select>
        </label>
        <label>
          File
          <input type="file" accept="application/pdf,image/*" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        </label>
        <button className="secondary-button" disabled={!file || busy} type="submit">
          Upload
        </button>
        {error && <p className="error">{error}</p>}
      </form>
    </section>
  );
}

function Timeline({ application }: { application: GrantApplication }) {
  return (
    <section className="panel">
      <div className="panel-title">
        <History size={18} />
        <h2>Status Timeline</h2>
      </div>
      <div className="timeline">
        {(application.statusHistory ?? []).map((entry) => (
          <div key={entry.id}>
            <span></span>
            <div>
              <strong>{statusLabels[entry.status]}</strong>
              <small>{formatDate(entry.createdAt)}</small>
              {entry.note && <p>{entry.note}</p>}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function DecisionPanel({ application, onAction }: {
  application: GrantApplication;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("Application satisfies the scientific travel grant criteria.");

  return (
    <section className="panel">
      <div className="panel-title">
        <ClipboardCheck size={18} />
        <h2>Review Decision</h2>
      </div>
      <label>
        Decision reason
        <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} />
      </label>
      <div className="button-row">
        <button className="primary-button" type="button" onClick={() => onAction(() => api.approveApplication(application.id, reason), "Application approved.")}>
          Approve
        </button>
        <button className="danger-button" type="button" onClick={() => onAction(() => api.refuseApplication(application.id, reason), "Application refused.")}>
          Refuse
        </button>
      </div>
    </section>
  );
}

function AdvancePanel({ application, onAction }: {
  application: GrantApplication;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<void>;
}) {
  const [amount, setAmount] = useState(application.advancePayment?.amount ?? application.requestedAmount);
  const [method, setMethod] = useState(application.advancePayment?.method ?? "Bank transfer");
  const [reference, setReference] = useState(application.advancePayment?.reference ?? "");
  const [paidAt, setPaidAt] = useState(todayInput());

  return (
    <section className="panel">
      <div className="panel-title">
        <Wallet size={18} />
        <h2>Advance Payment</h2>
      </div>
      <div className="form-grid two-cols">
        <label>
          Amount
          <input type="number" value={amount} onChange={(event) => setAmount(Number(event.target.value))} />
        </label>
        <label>
          Method
          <input value={method} onChange={(event) => setMethod(event.target.value)} />
        </label>
        <label>
          Reference
          <input value={reference} onChange={(event) => setReference(event.target.value)} />
        </label>
        <label>
          Paid at
          <input type="date" value={paidAt} onChange={(event) => setPaidAt(event.target.value)} />
        </label>
      </div>
      <button className="primary-button" type="button" onClick={() => onAction(() => api.recordAdvance(application.id, { amount, method, reference, paidAt }), "Advance recorded.")}>
        Record advance
      </button>
    </section>
  );
}

function ExpenseReportPanel({ application, onAction }: {
  application: GrantApplication;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<void>;
}) {
  const [summary, setSummary] = useState(application.expenseReport?.summary ?? "");
  const [items, setItems] = useState([
    { category: "Conference fee", description: "Registration", amount: 0 },
    { category: "Travel", description: "Transport", amount: 0 },
  ]);

  const updateItem = (index: number, key: "category" | "description" | "amount", value: string | number) => {
    setItems((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: value } : item));
  };

  return (
    <section className="panel">
      <div className="panel-title">
        <FileText size={18} />
        <h2>Expense Report</h2>
      </div>
      <label>
        Summary
        <textarea value={summary} onChange={(event) => setSummary(event.target.value)} rows={3} />
      </label>
      <div className="expense-items">
        {items.map((item, index) => (
          <div key={index} className="expense-row">
            <input value={item.category} onChange={(event) => updateItem(index, "category", event.target.value)} />
            <input value={item.description} onChange={(event) => updateItem(index, "description", event.target.value)} />
            <input type="number" value={item.amount} onChange={(event) => updateItem(index, "amount", Number(event.target.value))} />
          </div>
        ))}
      </div>
      <div className="button-row">
        <button className="secondary-button" type="button" onClick={() => setItems([...items, { category: "Other", description: "", amount: 0 }])}>
          Add item
        </button>
        <button className="primary-button" type="button" onClick={() => onAction(() => api.submitExpenseReport(application.id, { summary, items }), "Expense report submitted.")}>
          Submit report
        </button>
      </div>
    </section>
  );
}

function SettlementPanel({ application, onAction }: {
  application: GrantApplication;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<void>;
}) {
  const report = application.expenseReport;
  const [verified, setVerified] = useState(() =>
    Object.fromEntries((report?.items ?? []).map((item) => [item.id, item.verifiedAmount ?? item.amount])),
  );
  const [reference, setReference] = useState("");
  const [method, setMethod] = useState("Bank transfer");
  const settlement = report?.settlement;

  if (!report) return null;

  const verifyPayload = {
    items: report.items.map((item) => ({
      id: item.id,
      verifiedAmount: Number(verified[item.id] ?? item.amount),
    })),
  };

  return (
    <section className="panel">
      <div className="panel-title">
        <Wallet size={18} />
        <h2>Settlement</h2>
      </div>
      <div className="expense-items">
        {report.items.map((item) => (
          <div key={item.id} className="expense-row">
            <input value={item.category} readOnly />
            <input value={item.description} readOnly />
            <input type="number" value={verified[item.id] ?? item.amount} onChange={(event) => setVerified({ ...verified, [item.id]: Number(event.target.value) })} />
          </div>
        ))}
      </div>
      <div className="button-row">
        <button className="secondary-button" type="button" onClick={() => onAction(() => api.verifyExpenseReport(report.id, verifyPayload), "Expenses verified.")}>
          Verify expenses
        </button>
        <button className="primary-button" type="button" onClick={() => onAction(() => api.calculateSettlement(report.id), "Settlement calculated.")}>
          Calculate settlement
        </button>
      </div>
      {settlement && (
        <div className="settlement-result">
          <Detail label="Advance" value={formatMoney(settlement.advanceAmount)} />
          <Detail label="Verified expenses" value={formatMoney(settlement.verifiedExpenseAmount)} />
          <Detail label="Result" value={settlement.type} />
          <Detail label="Amount" value={formatMoney(settlement.amount)} />
        </div>
      )}
      {settlement && application.status !== "PAYMENT_CONFIRMED" && (
        <div className="form-grid two-cols">
          <label>
            Payment method
            <input value={method} onChange={(event) => setMethod(event.target.value)} />
          </label>
          <label>
            Payment reference
            <input value={reference} onChange={(event) => setReference(event.target.value)} />
          </label>
          <button className="primary-button full-span" type="button" onClick={() => onAction(() => api.confirmPayment(application.id, { settlementId: settlement.id, method, reference, confirmedAt: todayInput() }), "Payment confirmed.")}>
            Confirm payment
          </button>
        </div>
      )}
    </section>
  );
}

function QueuePage({ user, mode }: { user: User | null; mode: "reviewer" | "finance" }) {
  const { applications, loading, error } = useApplications();

  if (mode === "reviewer" && !hasRole(user, "REVIEWER", "ADMIN")) return <Navigate to="/dashboard" replace />;
  if (mode === "finance" && !hasRole(user, "FINANCE", "ADMIN")) return <Navigate to="/dashboard" replace />;

  const filtered = mode === "reviewer"
    ? applications.filter((application) => ["SUBMITTED", "UNDER_REVIEW"].includes(application.status))
    : applications.filter((application) =>
      ["APPROVED", "ADVANCE_RECORDED", "EXPENSE_REPORT_SUBMITTED", "EXPENSE_VERIFIED", "SETTLEMENT_CALCULATED"].includes(application.status),
    );

  return (
    <section className="page-grid">
      <div className="page-heading">
        <h2>{mode === "reviewer" ? "Review Queue" : "Finance Queue"}</h2>
        <span>{filtered.length} active items</span>
      </div>
      {error && <p className="error">{error}</p>}
      {loading ? <p>Loading queue...</p> : <ApplicationTable applications={filtered} />}
    </section>
  );
}

function AdminPage({ user }: { user: User | null }) {
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!hasRole(user, "ADMIN")) return;
    api.users().then(({ users }) => setUsers(users)).catch((error) => setError(readError(error)));
  }, [user]);

  if (!hasRole(user, "ADMIN")) return <Navigate to="/dashboard" replace />;

  return (
    <section className="panel table-panel">
      <div className="panel-title">
        <Users size={18} />
        <h2>Users</h2>
      </div>
      {error && <p className="error">{error}</p>}
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Roles</th>
            <th>Eligible</th>
          </tr>
        </thead>
        <tbody>
          {users.map((user) => (
            <tr key={user.id}>
              <td>{user.name}</td>
              <td>{user.email}</td>
              <td>{user.roles.join(", ")}</td>
              <td>{user.eligibleEmployee ? "Yes" : "No"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function AuditPage({ user }: { user: User | null }) {
  const [logs, setLogs] = useState<Array<{ id: string; action: string; objectType: string; result: string; userRole: string; createdAt: string; user?: { name: string } | null }>>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!hasRole(user, "ADMIN")) return;
    api.auditLogs().then(({ logs }) => setLogs(logs)).catch((error) => setError(readError(error)));
  }, [user]);

  if (!hasRole(user, "ADMIN")) return <Navigate to="/dashboard" replace />;

  return (
    <section className="panel table-panel">
      <div className="panel-title">
        <History size={18} />
        <h2>Audit Log</h2>
      </div>
      {error && <p className="error">{error}</p>}
      <table>
        <thead>
          <tr>
            <th>Action</th>
            <th>Object</th>
            <th>User</th>
            <th>Role</th>
            <th>Result</th>
            <th>Date</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => (
            <tr key={log.id}>
              <td>{log.action}</td>
              <td>{log.objectType}</td>
              <td>{log.user?.name ?? "System"}</td>
              <td>{log.userRole}</td>
              <td>{log.result}</td>
              <td>{formatDate(log.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export default App;
