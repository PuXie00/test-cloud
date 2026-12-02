// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import type { ProjectRecord } from "@/app/project/project-types";
import { ProjectCenterScreen } from "./project-center-screen";

const state = vi.hoisted(() => ({
  project: {
    loading: true,
    error: null,
    pendingRecovery: { name: "启动工程" } as { name: string } | null,
    currentProject: null as ProjectRecord | null,
    selectedProject: null,
    filteredProjects: [],
    searchQuery: "",
    refreshHistory: vi.fn(),
    setSelectedProjectId: vi.fn(),
  },
}));
vi.mock("@/app/project/use-project", () => ({ useProject: () => state.project }));

beforeEach(() => {
  state.project.loading = true;
  state.project.pendingRecovery = { name: "启动工程" };
  state.project.currentProject = null;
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
