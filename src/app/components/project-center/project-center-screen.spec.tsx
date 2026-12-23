// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import type { ProjectRecord } from "@/app/project/project-types";
import { ProjectCenterScreen } from "./project-center-screen";

const state = vi.hoisted(() => ({
  project: {
    loading: true,
    error: null,
    pendingRecovery: { name: "启动工程" } as { name: string } | null,
    currentProject: null as ProjectRecord | null,
    selectedProject: null as ProjectRecord | null,
    isDirty: false,
    renameProject: vi.fn(),
    filteredProjects: [],
    searchQuery: "",
    refreshHistory: vi.fn(),
    setSelectedProjectId: vi.fn(),
  },
}));
const permissions = vi.hoisted(() => ({ files: true }));
vi.mock("@/app/auth/permissions", () => ({
  usePermissions: () => ({ can: (id: string) => id !== "project.files" || permissions.files }),
}));
const toast = vi.hoisted(() => ({ warning: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => state.project }));

beforeEach(() => {
  state.project.loading = true;
  state.project.pendingRecovery = { name: "启动工程" };
  state.project.currentProject = null;
  state.project.selectedProject = null;
  state.project.isDirty = false;
  state.project.refreshHistory.mockResolvedValue(undefined);
  permissions.files = true;
  vi.clearAllMocks();
});
afterEach(cleanup);

const routes = () => (
  <MemoryRouter initialEntries={["/project-center"]}>
    <Routes>
      <Route path="/project-center" element={<ProjectCenterScreen />} />
      <Route path="/console" element={<p>测试控制台</p>} />
    </Routes>
  </MemoryRouter>
);

it("启动恢复后进入控制台", () => {
  const view = render(routes());
  state.project.loading = false;
  state.project.pendingRecovery = null;
  state.project.currentProject = GZ_2025_RECORD;
  view.rerender(routes());
  expect(screen.getByText("测试控制台")).toBeTruthy();
});

it("取消启动恢复时留在工程中心", () => {
  const view = render(routes());
  state.project.loading = false;
  state.project.pendingRecovery = null;
  view.rerender(routes());
  expect(screen.queryByText("测试控制台")).toBeNull();
  expect(screen.getByText("工程中心")).toBeTruthy();
});

describe("重命名工程", () => {
  const show = (patch: Partial<typeof state.project> = {}) => {
    Object.assign(state.project, {
      loading: false, pendingRecovery: null, currentProject: GZ_2025_RECORD, selectedProject: GZ_2025_RECORD, ...patch,
    });
    render(routes());
  };
  const submit = async (name: string) => {
    fireEvent.change(screen.getByLabelText("工程名称"), { target: { value: name } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "保存" })); });
  };

  it("带出原名，重名时留在弹窗里说明原因，改好后关闭", async () => {
    show();
    // 和打开、另存为同一列，按钮上直接写着字
    fireEvent.click(screen.getByText("重命名工程"));
    expect((screen.getByLabelText("工程名称") as HTMLInputElement).value).toBe(GZ_2025_RECORD.name);
    await submit("  ");
    expect(screen.getByText("请输入工程名称")).toBeTruthy();
    expect(state.project.renameProject).not.toHaveBeenCalled();
    state.project.renameProject.mockRejectedValueOnce(new Error("工程已存在: 备用"));
    await submit("备用");
    expect(screen.getByText("工程已存在: 备用")).toBeTruthy();
    await submit("首演版");
    expect(state.project.renameProject).toHaveBeenLastCalledWith(GZ_2025_RECORD.folderName, "首演版");
    expect(screen.queryByLabelText("工程名称")).toBeNull();
    expect(toast.success).toHaveBeenCalledWith("已重命名为「首演版」");
  });

  it("当前工程有未保存修改时先提示保存", () => {
    show({ isDirty: true });
    fireEvent.click(screen.getByRole("button", { name: "重命名工程" }));
    expect(toast.warning).toHaveBeenCalledWith("请先保存当前工程，再改名");
    expect(screen.queryByLabelText("工程名称")).toBeNull();
  });

  it("没有工程文件管理权限，或工程版本过高时没有入口", () => {
    permissions.files = false;
    show();
    expect(screen.queryByRole("button", { name: "重命名工程" })).toBeNull();
    cleanup();
    permissions.files = true;
    show({ selectedProject: { ...GZ_2025_RECORD, compat: "too-new" } });
    expect(screen.queryByRole("button", { name: "重命名工程" })).toBeNull();
  });
});
