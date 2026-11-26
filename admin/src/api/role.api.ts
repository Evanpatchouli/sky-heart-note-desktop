import { type BaseQueryPageParams, type PaginatedResult } from '@sky-club/common';
import type Resp from "@/models/Resp";
import { createAppRequest } from "./request";

const appRequest = createAppRequest("/admin/role");

export interface RoleSummary {
  id: string;
  role_name: string;
  role_code: string;
}

export interface Role extends RoleSummary {
  description: string;
  permissions: Permission[];
}

interface Permission {
  id: string;
  perm_name: string;
  perm_code: string;
  description: string;
}

export const queryAllRoles = (params: {
  withPermission?: boolean;
  simplify?: boolean;
}): Promise<Resp<Role[]>> => appRequest.get("/all", { params });

export const queryRolePage = (params: BaseQueryPageParams & { q?: string }): Promise<Resp<PaginatedResult<Role>>> => appRequest.get("/", { params });
