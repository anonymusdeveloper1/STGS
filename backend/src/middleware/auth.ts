import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { RoleName } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../prisma.js";

type JwtPayload = {
  sub: string;
};

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;

  if (!token) {
    return res.status(401).json({ message: "Authentication required." });
  }

  try {
    const payload = jwt.verify(token, config.jwtSecret) as JwtPayload;
    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      include: { roles: true, employee: true },
    });

    if (!user || !user.active) {
      return res.status(401).json({ message: "Invalid session." });
    }

    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      roles: user.roles.map((role) => role.name),
      employeeId: user.employee?.id,
      eligibleEmployee: user.employee?.eligible ?? false,
    };

    next();
  } catch {
    return res.status(401).json({ message: "Invalid session." });
  }
}

export function requireRoles(...roles: RoleName[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ message: "Authentication required." });
    }

    if (!roles.some((role) => req.user?.roles.includes(role))) {
      return res.status(403).json({ message: "You do not have permission to perform this action." });
    }

    next();
  };
}

export function hasRole(req: Request, role: RoleName) {
  return req.user?.roles.includes(role) ?? false;
}
