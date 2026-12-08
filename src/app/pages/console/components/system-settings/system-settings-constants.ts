import type { LucideIcon } from "lucide-react";
import { Bell, Gamepad2, Globe, Info, Palette, PackageCheck, UserRound } from "lucide-react";
import type { PermissionId } from "@shared/auth/permissions";
import type { SettingsNavId, SettingsNavItem } from "./system-settings-types";

/** 控台校准按硬件配置开放；会修改本机配置的分类需要系统设置权限。 */
export const SETTINGS_NAV_ITEMS: (SettingsNavItem & { icon: LucideIcon; permission?: PermissionId })[] = [
  { id: "user", label: "用户", icon: UserRound },
  { id: "interface", label: "界面设置", icon: Palette, permission: "system.settings" },
  { id: "calibration", label: "控台校准", icon: Gamepad2 },
  { id: "network", label: "网络配置", icon: Globe, permission: "system.settings" },
  { id: "notifications", label: "通知与声音", icon: Bell, permission: "system.settings" },
  { id: "update", label: "软件更新", icon: PackageCheck, permission: "system.settings" },
  { id: "about", label: "关于软件", icon: Info },
];

export const DEFAULT_SETTINGS_NAV: SettingsNavId = "user";

export const SOFTWARE_INFO = {
  softwareName: "YZDITEC 舞台控制系统",
  version: "v1.0.0-demo",
  copyright: "© 2026 岳中数字科技有限公司",
};

export const NETWORK_PLACEHOLDER = {
  ip: "192.168.1.100",
  subnet: "255.255.255.0",
  gateway: "192.168.1.1",
  dns: "192.168.1.1",
  port: "502",
};
