// router/generator.tsx
import type { RouteObject } from "react-router";
import AuthRoute from "@/components/AuthRoute";
import { type RouteConfig } from "./config";

// 将配置转换为 React Router 路由对象
export function generateRoutes(configs: RouteConfig[]): RouteObject[] {
  return configs.map((config) => {
    const handle = { breadcrumb: config.label };
    if (!config.component) {
      // 无路径分组只参与面包屑匹配，子页面沿用现有 Outlet 上下文。
      return { handle, children: generateRoutes(config.children) };
    }

    return {
      path: config.path,
      handle,
      element: config.permission ? (
        <AuthRoute permission={config.permission} role={config.roles}>
          <config.component />
        </AuthRoute>
      ) : (
        <config.component />
      ),
      children: config.children ? generateRoutes(config.children) : undefined,
    };
  });
}

// 过滤有权限的路由（用于生成菜单）
export function filterAuthorizedRoutes(
  configs: RouteConfig[],
  hasPermission: (code: string) => boolean,
  hasRole: (code: string) => boolean
): RouteConfig[] {
  return configs
    .filter((config) => {
      // 检查权限
      if (config.permission && !hasPermission(config.permission)) {
        return false;
      }
      // 检查角色
      if (config.roles) {
        if (typeof config.roles === 'string') {
          if (!hasRole(config.roles)) {
            return false;
          } else if (Array.isArray(config.roles) && !config.roles.some(role => hasRole(role))) {
            return false;
          }
        }
        // 隐藏菜单
        if (config.hideInMenu) {
          return false;
        }
        return true;
      }
      return true;
    })
    .map((config) => config.children
      ? { ...config, children: filterAuthorizedRoutes(config.children, hasPermission, hasRole) }
      : { ...config })
    .filter((config) => {
      // 如果父路由没有子路由了，且本身没有component，则过滤掉
      if (config.children && config.children.length === 0 && !config.component) {
        return false;
      }
      return true;
    });
}
