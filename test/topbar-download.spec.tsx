// @vitest-environment jsdom
/** 下载只发给工程不匹配、还连着的主控，只看它们的轴有没有在动 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TopBar } from "@/app/pages/console/components/TopBar";
import { testSessions } from "@/app/pages/console/hooks/plc-sessions.fixture";

const { state, toast } = vi.hoisted(() => ({
  state: { mismatch: [] as number[], moving: [] as number[] },
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/app/auth/use-auth", () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock("@/app/license/use-license", () => ({ useLicense: () => ({ state: { info: null } }) }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { id: "p", name: "工程" } }) }));
vi.mock("@/app/pages/console/hooks/use-console-mode", () => ({ useConsoleMode: () => ({ mode: "rehearsal", isLocked: false }) }));
vi.mock("@/app/pages/console/hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: "devices" }) }));
vi.mock("@/app/pages/console/hooks/use-program", () => ({ useProgram: () => ({ program: { name: "", chapters: [] } }) }));
vi.mock("@/app/pages/console/hooks/axis-motion", () => ({
  useSetupMotionLock: () => null, useAxisMotion: () => ({ movingAxisIds: state.moving }),
}));
vi.mock("@/app/pages/console/hooks/plc-runtime-provider", () => ({
  usePlcRuntime: () => ({
    shouldShowMismatchDialog: false, markMismatchDialogConsumed: vi.fn(),
    summary: { plcs: [1, 2, 3].map((plcId) => ({ plcId, projectMismatch: state.mismatch.includes(plcId) })) },
    // 1 号主控的轴 11，2 号的 12，3 号的 13
    sessions: testSessions({ 1: [11], 2: [12], 3: [13] }, { 1: {} }),
  }),
}));
vi.mock("@/app/pages/console/components/login-overlay/console-login-context", () => ({
  useConsoleLogin: () => ({ switchUserOpen: false }),
}));
vi.mock("@/app/pages/console/hooks/use-save-project", () => ({ useSaveProject: () => vi.fn() }));
vi.mock("@/app/pages/console/hooks/project-leave-guard-provider", () => ({ useConfirmProjectLeave: () => vi.fn() }));
vi.mock("@/app/pages/console/components/action-builder/use-action-builder", () => ({ useActionBuilder: () => ({}) }));
vi.mock("@/app/pages/console/components/drive-debug/alignment-checklist/alignment-checklist-provider", () => ({
  useAlignmentChecklist: () => ({ allConfirmed: true }),
}));
vi.mock("@/app/pages/console/components/drive-debug/alignment-checklist/alignment-checklist-dialog", () => ({ AlignmentChecklistDialog: () => null }));
vi.mock("@/app/pages/console/components/system-status/system-status-popover", () => ({ SystemStatusPopover: () => null }));
vi.mock("@/app/pages/console/components/operation-log/operation-log-dialog", () => ({ OperationLogDialog: () => null }));
vi.mock("@/app/pages/console/components/permissions/permissions-dialog", () => ({ PermissionsDialog: () => null }));
vi.mock("@/app/pages/console/components/hot-standby/hot-standby-dialog", () => ({ HotStandbyDialog: () => null }));
vi.mock("@/app/pages/console/components/hot-standby/hot-standby-pill", () => ({ HotStandbyPill: () => null }));
vi.mock("@/app/components/project-center", () => ({ ProjectCenterDialog: () => null }));
vi.mock("@/app/panel/console-panel-controls", () => ({ ConsolePanelControls: () => null }));

const downloadPlcProject = vi.fn(async () => ({ success: true }));
beforeEach(() => {
  Object.assign(state, { mismatch: [], moving: [] });
  vi.stubGlobal("csocketApi", { downloadPlcProject });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const open = () => { render(<TopBar onStop={vi.fn()} />); };
const download = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "下载当前工程到主控" })); });

it("只发给工程不匹配的主控；别的主控上有轴在动也不挡", async () => {
  state.mismatch = [2];
  state.moving = [11];
  open();
  await download();
  expect(downloadPlcProject).toHaveBeenCalledWith([{ deviceId: 2 }]);
});

it.each([["要下载的主控上的轴", 12], ["不在工程里的轴", 99]])("%s在动时不下载", async (_name, axis) => {
  state.mismatch = [2];
  state.moving = [axis];
  open();
  await download();
  expect(downloadPlcProject).not.toHaveBeenCalled();
  expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining("1 个轴运动中"));
});

it("都匹配或不匹配的那台离线时没有下载按钮", () => {
  open();
  expect(screen.queryByRole("button", { name: "下载当前工程到主控" })).toBeNull();
});
