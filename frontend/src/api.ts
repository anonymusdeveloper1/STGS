import type { AuditLog, Budget, GrantApplication, Notification, User } from "./types";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:4000/api";
const TOKEN_KEY = "stgs_token";

export class ApiError extends Error {
  status: number;
  details: unknown;

  constructor(status: number, message: string, details: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

async function request<T>(path: string, options: RequestInit = {}) {
  const token = getToken();
  const headers = new Headers(options.headers);

  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
  });

  const text = await response.text();
  const data = text ? JSON.parse(text) : null;

  if (!response.ok) {
    throw new ApiError(response.status, data?.message ?? "Request failed.", data);
  }

  return data as T;
}

export const api = {
  async login(email: string, password: string) {
    return request<{ token: string; user: User }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
  },
  async me() {
    return request<{ user: User }>("/auth/me");
  },
  async listApplications() {
    return request<{ applications: GrantApplication[] }>("/applications");
  },
  async getApplication(id: string) {
    return request<{ application: GrantApplication }>(`/applications/${id}`);
  },
  async createApplication(input: unknown) {
    return request<{ application: GrantApplication }>("/applications", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  async uploadDocument(applicationId: string, formData: FormData) {
    return request<{ document: unknown }>(`/applications/${applicationId}/documents`, {
      method: "POST",
      body: formData,
    });
  },
  async submitApplication(id: string) {
    return request<{ application: GrantApplication }>(`/applications/${id}/submit`, {
      method: "POST",
    });
  },
  async approveApplication(id: string, reason: string) {
    return request<{ application: GrantApplication }>(`/applications/${id}/approve`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  },
  async refuseApplication(id: string, reason: string) {
    return request<{ application: GrantApplication }>(`/applications/${id}/refuse`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  },
  async recordAdvance(id: string, input: unknown) {
    return request<{ application: GrantApplication }>(`/applications/${id}/advance`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  async submitExpenseReport(id: string, input: unknown) {
    return request<{ application: GrantApplication }>(`/applications/${id}/expense-report`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  async verifyExpenseReport(id: string, input: unknown) {
    return request<{ report: unknown }>(`/expense-reports/${id}/verify`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  async calculateSettlement(id: string) {
    return request<{ settlement: unknown }>(`/expense-reports/${id}/settlement`, {
      method: "POST",
    });
  },
  async confirmPayment(applicationId: string, input: unknown) {
    return request<{ application: GrantApplication }>(`/applications/${applicationId}/payment-confirmation`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  async currentBudget() {
    return request<{ budget: Budget }>("/budget/current");
  },
  async notifications() {
    return request<{ notifications: Notification[] }>("/notifications");
  },
  async auditLogs() {
    return request<{ logs: AuditLog[] }>("/audit-logs");
  },
  async users() {
    return request<{ users: User[] }>("/admin/users");
  },
};
