import type { RoleName } from "@prisma/client";

declare global {
  namespace Express {
    interface UserContext {
      id: string;
      email: string;
      name: string;
      roles: RoleName[];
      employeeId?: string;
      eligibleEmployee: boolean;
    }

    interface Request {
      user?: UserContext;
    }
  }
}

export {};
