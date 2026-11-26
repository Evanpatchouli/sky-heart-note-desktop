import type Resp from "@/models/Resp";
import { createAppRequest } from "./request";
import type { PaginatedResult } from "@sky-club/common";
import type { RoleSummary } from "./role.api";

const appRequest = createAppRequest("/admin/user-manage");

export interface ManagedUser {
  id: string;
  nickname?: string;
  username?: string;
  email?: string;
  phone?: string;
  roles?: RoleSummary[];
  status: number;
  is_bootstrap_admin?: boolean;
}

export const queryUserPage = (params: {
  page: number;
  size: number;
  id?: string;
}): Promise<Resp<PaginatedResult<ManagedUser>>> =>
  appRequest.get("/", { params });

export const getUserDetail = (id: string): Promise<Resp<Record<string, unknown>>> =>
  appRequest.get(`/${id}`);

export const toggleUserStatus = (id: string): Promise<Resp<void>> =>
  appRequest.put(`/${id}/status`);

export const updatePhone = (id: string, phone: string): Promise<Resp<void>> =>
  appRequest.put(`/${id}/phone`, { phone });

export const updateEmail = (id: string, email: string): Promise<Resp<void>> =>
  appRequest.put(`/${id}/email`, { email });

export const updateRoles = (id: string, roleIds: string[]): Promise<Resp<void>> =>
  appRequest.put(`/${id}/roles`, { roleIds });

export const resetPassword = (id: string): Promise<Resp<{ password: string }>> =>
  appRequest.put(`/${id}/reset-password`);

export const deleteUser = (id: string): Promise<Resp<void>> =>
  appRequest.delete(`/${id}`);

export const restoreUser = (id: string): Promise<Resp<void>> =>
  appRequest.put(`/${id}/restore`);
