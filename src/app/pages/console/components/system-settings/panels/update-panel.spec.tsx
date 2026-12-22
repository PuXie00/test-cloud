// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateDownloadProgress, UpdateImportProgress, UpdateStatus } from "@shared/update/types";
import type { UpdateAPI } from "@/types/electron";
import { UpdatePanel } from "./update-panel";

const motion = vi.hoisted(() => ({ movingAxisIds: [] as number[] }));
const runningActions = vi.hoisted(() => new Set<number>());
const confirmLeave = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../../hooks/axis-motion", () => ({ useAxisMotion: () => motion }));
vi.mock("../../../hooks/action-run", () => ({ useRunningActionIds: () => runningActions }));
vi.mock("../../../hooks/project-leave-guard-provider", () => ({ useConfirmProjectLeave: () => confirmLeave }));

const baseStatus = (patch: Partial<UpdateStatus> = {}): UpdateStatus => ({
  currentVersion: "1.1.0",
  target: { target: "win-pc", product: "yzapp", platform: "win32", arch: "x64" },
  installSupported: true,
  installUnsupportedReason: null,
  signingKeyConfigured: true,
  onlineUrl: null,
  packages: [
    { version: "1.2.0", releasedAt: "2026-11-20T08:00:00.000Z", notes: "新功能", sizeBytes: 150 * 1024 * 1024, relation: "newer" },
    { version: "1.1.0", releasedAt: "2026-11-01T08:00:00.000Z", notes: "", sizeBytes: 1, relation: "current" },
    { version: "1.0.0", releasedAt: "2026-10-01T08:00:00.000Z", notes: "", sizeBytes: 1, relation: "older" },
  ],
  download: null,
  importing: null,
  ...patch,
});

let progressListener: ((progress: UpdateDownloadProgress | null) => void) | null = null;
let importListener: ((progress: UpdateImportProgress | null) => void) | null = null;
/** 导入一直不结束，方便看过程中的界面；测试里手动 resolve */
let finishImport: ((value: Awaited<ReturnType<UpdateAPI["importPackage"]>>) => void) | null = null;

const installApi = (status: UpdateStatus) => {
  const api = {
    status: vi.fn(async () => ({ ok: true as const, data: status })),
    pickPackage: vi.fn(async () => ({
      ok: true as const,
      data: { filePath: "E:\\yzapp_1.2.0_win32-x64.yzupd", fileName: "yzapp_1.2.0_win32-x64.yzupd", sizeBytes: 150 * 1024 * 1024 },
    })),
    scanDirectory: vi.fn<UpdateAPI["scanDirectory"]>(async () => ({
      ok: true as const,
      data: {
        filePath: "/media/usb/yzapp-linux-three_1.3.0_x64.yzupd",
        fileName: "yzapp-linux-three_1.3.0_x64.yzupd",
        sizeBytes: 155 * 1024 * 1024,
        version: "1.3.0",
        releasedAt: "2026-12-01T00:00:00.000Z",
        notes: "优化三屏操作",
      },
    })),
    importPackage: vi.fn(
      () =>
        new Promise((resolve) => {
          finishImport = resolve;
        }) as ReturnType<UpdateAPI["importPackage"]>,
    ),
    onImportProgress: vi.fn((listener: (progress: UpdateImportProgress | null) => void) => {
      importListener = listener;
      return () => {
        importListener = null;
      };
    }),
    check: vi.fn(async () => ({
      ok: true as const,
      data: {
        latest: {
          version: "1.3.0",
          releasedAt: "2026-12-01T00:00:00.000Z",
          notes: "修了很多问题",
          target: "win-pc" as const,
          product: "yzapp",
          platform: "win32",
          arch: "x64",
          file: "yzapp_1.3.0_win32-x64.yzupd",
          size: 1024 * 1024,
          sha512: "x",
        },
        relation: "newer" as const,
        stored: false,
      },
    })),
    download: vi.fn(() => new Promise<never>(() => undefined)),
    cancelDownload: vi.fn(async () => ({ ok: true as const, data: null })),
    install: vi.fn(async () => ({ ok: true as const, data: null })),
    onProgress: vi.fn((listener: (progress: UpdateDownloadProgress | null) => void) => {
      progressListener = listener;
      return () => {
        progressListener = null;
      };
    }),
  } satisfies UpdateAPI;
  window.updateAPI = api;
  return api;
};

const confirm = vi.fn(async () => true);

beforeEach(() => {
  motion.movingAxisIds = [];
  runningActions.clear();
  confirm.mockClear();
  confirmLeave.mockClear();
  window.toolAPI = { confirm } as unknown as typeof window.toolAPI;
});

afterEach(() => {
  cleanup();
  delete window.updateAPI;
  progressListener = null;
  importListener = null;
  finishImport = null;
});

describe("软件更新", () => {
  it.each([
    ["win-pc", "win32", "yzapp", "电脑版"],
    ["linux-single", "linux", "yzapp", "单屏控台版"],
    ["linux-three", "linux", "yzapp-three-screen", "三屏控台版"],
  ] as const)("已安装版本按机型和架构显示 %s", async (target, platform, product, label) => {
    installApi(baseStatus({ target: { target, platform, product, arch: "x64" } }));
    render(<UpdatePanel />);
    expect(await screen.findByText(`${label} x64`)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/linux|windows?|win32/i);
  });

  it("列出本机升级包：新的能装，旧的能回退，当前版本没有按钮", async () => {
    installApi(baseStatus());
    render(<UpdatePanel />);
    expect(await screen.findAllByText("v1.1.0")).toHaveLength(2);
    expect(screen.getByText("可升级")).toBeTruthy();
    expect(screen.getByText("当前版本")).toBeTruthy();
    expect(screen.getByText("可回退")).toBeTruthy();
    expect(screen.getByRole("button", { name: "安装" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "回退到此版本" })).toBeTruthy();
    expect(screen.getByText("新功能")).toBeTruthy();
    expect(screen.getByText(/还没有配置更新服务器/)).toBeTruthy();
  });

  it("安装：确认后交给主进程", async () => {
    const api = installApi(baseStatus());
    render(<UpdatePanel />);
    fireEvent.click(await screen.findByRole("button", { name: "安装" }));
    await waitFor(() => expect(api.install).toHaveBeenCalledWith({ version: "1.2.0" }));
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "安装升级", message: "电脑版 x64 从 v1.1.0 升级到 v1.2.0？" }),
    );
    expect(JSON.stringify(confirm.mock.calls)).not.toContain("自动恢复原版本");
  });

  it("回退：提醒新版本存的工程会显示版本过高", async () => {
    const api = installApi(baseStatus());
    render(<UpdatePanel />);
    fireEvent.click(await screen.findByRole("button", { name: "回退到此版本" }));
    await waitFor(() => expect(api.install).toHaveBeenCalledWith({ version: "1.0.0" }));
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "回退版本", danger: true, detail: expect.stringContaining("版本过高") }),
    );
  });

  it.each([
    ["linux-single", "yzapp", "单屏控台版", "升级", "1.2.0"],
    ["linux-three", "yzapp-three-screen", "三屏控台版", "升级", "1.2.0"],
    ["linux-three", "yzapp-three-screen", "三屏控台版", "回退", "1.0.0"],
  ] as const)("%s %s %s %s时提示保留工程和配置，失败自动恢复", async (target, product, label, action, version) => {
    const api = installApi(baseStatus({ target: { target, product, platform: "linux", arch: "x64" } }));
    render(<UpdatePanel />);
    fireEvent.click(await screen.findByRole("button", { name: action === "回退" ? "回退到此版本" : "升级" }));
    await waitFor(() => expect(api.install).toHaveBeenCalledWith({ version }));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: `${label} x64 从 v1.1.0 ${action}到 v${version}？`,
      detail: expect.stringMatching(/原目录重启.*工程、设备授权和现场配置会保留.*自动恢复原版本/),
      confirmLabel: action,
    }));
    expect(confirmLeave).toHaveBeenCalledWith("update");
    expect((await screen.findByRole("status", { name: "更新准备" })).textContent).toContain(`v${version}`);
    expect(document.body.textContent + JSON.stringify(confirm.mock.calls)).not.toMatch(/linux|windows?|win32|系统授权|授权窗口|管理员|密码|安装/i);
  });

  it("更新预检查期间重新打开设置，显示目标版本并阻止重复提交，预检查结束后恢复操作", async () => {
    const ready = baseStatus({ target: { target: "linux-single", product: "yzapp", platform: "linux", arch: "x64" } });
    const api = installApi({ ...ready, installingVersion: "1.2.0" });
    vi.useFakeTimers();
    try {
      await act(async () => { render(<UpdatePanel />); });
      expect(screen.getByRole("status", { name: "更新准备" }).textContent).toContain("v1.2.0");
      const upgrade = screen.getByRole("button", { name: "升级" }) as HTMLButtonElement;
      expect(upgrade.disabled).toBe(true);
      expect((screen.getByRole("button", { name: /选择升级包/ }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(upgrade);
      expect(api.install).not.toHaveBeenCalled();
      api.status.mockResolvedValue({ ok: true, data: ready });
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(screen.queryByRole("status", { name: "更新准备" })).toBeNull();
      expect(upgrade.disabled).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(api.status).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("不能在软件里升级时说明原因，还能导入", async () => {
    installApi(
      baseStatus({
        target: { target: "linux-single", product: "yzapp", platform: "linux", arch: "x64" },
        installSupported: false,
        installUnsupportedReason: "当前程序目录不可写",
      }),
    );
    render(<UpdatePanel />);
    expect(await screen.findByText(/不能在软件里升级（当前程序目录不可写/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "升级" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /选择升级包/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("有轴在动时不装，也不问", async () => {
    motion.movingAxisIds = [3, 5];
    const api = installApi(baseStatus());
    render(<UpdatePanel />);
    fireEvent.click(await screen.findByRole("button", { name: "安装" }));
    await act(async () => undefined);
    expect(confirm).not.toHaveBeenCalled();
    expect(api.install).not.toHaveBeenCalled();
  });

  it("动作运行中禁止回退，取消离开工程也不会启动安装", async () => {
    runningActions.add(3);
    const api = installApi(baseStatus());
    render(<UpdatePanel />);
    fireEvent.click(await screen.findByRole("button", { name: "回退到此版本" }));
    expect(confirm).not.toHaveBeenCalled();
    runningActions.clear();
    confirmLeave.mockResolvedValueOnce(false);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "安装" })); });
    expect(confirmLeave).toHaveBeenCalledWith("update");
    expect(api.install).not.toHaveBeenCalled();
  });

  it("没配签名公钥：提示，不能导入也不能装", async () => {
    installApi(baseStatus({ signingKeyConfigured: false }));
    render(<UpdatePanel />);
    expect(await screen.findByText(/没有配置升级签名公钥/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /选择升级包/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "扫描 U 盘" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "安装" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("在线更新：检查、下载并显示进度", async () => {
    const api = installApi(baseStatus({ onlineUrl: "https://updates.example.com/yzapp/" }));
    render(<UpdatePanel />);
    fireEvent.click(await screen.findByRole("button", { name: /检查更新/ }));
    expect(await screen.findByText("发现新版本 v1.3.0")).toBeTruthy();
    expect(screen.getByText("修了很多问题")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    expect(api.download).toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "扫描 U 盘" }) as HTMLButtonElement).disabled).toBe(true);
    act(() => progressListener?.({ version: "1.3.0", received: 512 * 1024, total: 1024 * 1024 }));
    expect(screen.getByText("v1.3.0 50%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消下载" }));
    expect(api.cancelDownload).toHaveBeenCalled();
  });

  it("选完升级包马上显示进度，按步骤更新，完成后消失", async () => {
    const api = installApi(baseStatus());
    render(<UpdatePanel />);
    fireEvent.click(await screen.findByRole("button", { name: /选择升级包/ }));

    // 主进程的第一条进度到达前也显示读取状态，不向操作员展示内部平台文件名
    const row = await screen.findByRole("status", { name: "导入进度" });
    expect(row.textContent).toContain("正在读取升级包");
    expect(row.textContent).toContain("150.0 MB");
    expect(row.textContent).not.toMatch(/linux|windows?|win32/i);
    expect(api.importPackage).toHaveBeenCalledWith({ filePath: "E:\\yzapp_1.2.0_win32-x64.yzupd" });
    expect((screen.getByRole("button", { name: /正在导入/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "扫描 U 盘" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "安装" }) as HTMLButtonElement).disabled).toBe(true);

    act(() => importListener?.({ fileName: "yzapp_1.2.0_win32-x64.yzupd", stage: "read", received: 75, total: 150 }));
    expect(row.textContent).toContain("50%");
    act(() => importListener?.({ fileName: "yzapp_1.2.0_win32-x64.yzupd", stage: "extract", received: 0, total: 0 }));
    expect(row.textContent).toContain("正在解压");
    expect(row.textContent).not.toContain("%");
    act(() => importListener?.({ fileName: "yzapp_1.2.0_win32-x64.yzupd", stage: "verify", received: 30, total: 40 }));
    expect(row.textContent).toContain("正在校验安装程序");
    expect(row.textContent).toContain("75%");

    await act(async () => {
      finishImport?.({
        ok: true,
        data: { version: "1.2.0", releasedAt: "", notes: "", sizeBytes: 1, relation: "newer" },
      });
    });
    await waitFor(() => expect(screen.queryByRole("status", { name: "导入进度" })).toBeNull());
    expect(screen.getByRole("button", { name: /选择升级包/ })).toBeTruthy();
  });

  it("从 U 盘推荐匹配机型的版本，确认后才导入该版本，不会自动安装", async () => {
    const api = installApi(baseStatus({
      target: { target: "linux-three", platform: "linux", arch: "x64", product: "yzapp-three-screen" },
    }));
    render(<UpdatePanel />);
    fireEvent.click(await screen.findByRole("button", { name: "扫描 U 盘" }));
    const result = await screen.findByRole("status", { name: "推荐升级包" });
    expect(result.textContent).toContain("三屏控台版 x64");
    expect(result.textContent).toContain("v1.3.0");
    expect(result.textContent).toContain("2026-12-01");
    expect(result.textContent).toContain("155.0 MB");
    expect(result.textContent).toContain("优化三屏操作");
    expect(result.textContent).not.toMatch(/linux|windows?|win32/i);
    expect(api.importPackage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "导入" }));
    expect(api.pickPackage).not.toHaveBeenCalled();
    expect(api.importPackage).toHaveBeenCalledWith({
      filePath: "/media/usb/yzapp-linux-three_1.3.0_x64.yzupd",
      expectedVersion: "1.3.0",
    });
    expect(screen.queryByRole("status", { name: "推荐升级包" })).toBeNull();
    expect(screen.getByRole("status", { name: "导入进度" }).textContent).not.toMatch(/linux|windows?|win32/i);
    await act(async () => {
      finishImport?.({ ok: true, data: { version: "1.3.0", releasedAt: "", notes: "", sizeBytes: 1, relation: "newer" } });
    });
    expect(api.install).not.toHaveBeenCalled();
  });

  it("扫描没有合适的升级包时保留提示，取消选择不会报错或触发导入", async () => {
    const api = installApi(baseStatus());
    api.scanDirectory.mockResolvedValueOnce({ ok: false, code: "NO_MATCH", message: "没有适用于电脑版 x64 的新版本" });
    api.scanDirectory.mockResolvedValueOnce({ ok: false, code: "CANCELLED", message: "已取消" });
    render(<UpdatePanel />);
    const scan = await screen.findByRole("button", { name: "扫描 U 盘" });
    fireEvent.click(scan);
    expect((await screen.findByRole("alert")).textContent).toContain("没有适用于电脑版 x64 的新版本");
    await act(async () => { fireEvent.click(scan); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.importPackage).not.toHaveBeenCalled();
  });

  it("错包时在选择操作旁显示本机和升级包的机型，允许重新选择", async () => {
    installApi(baseStatus({ target: { target: "linux-three", platform: "linux", product: "yzapp-three-screen", arch: "x64" } }));
    render(<UpdatePanel />);
    fireEvent.click(await screen.findByRole("button", { name: /选择升级包/ }));
    await screen.findByRole("status", { name: "导入进度" });
    await act(async () => {
      finishImport?.({
        ok: false, code: "WRONG_PRODUCT", message: "本机是三屏控台版 x64，所选升级包是单屏控台版 x64",
      });
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("三屏控台版 x64");
    expect(alert.textContent).toContain("单屏控台版 x64");
    expect((screen.getByRole("button", { name: /选择升级包/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("关掉再打开设置时，主进程还在导入就接着显示", async () => {
    installApi(
      baseStatus({ importing: { fileName: "big.yzupd", stage: "verify", received: 1, total: 4 } }),
    );
    render(<UpdatePanel />);
    const row = await screen.findByRole("status", { name: "导入进度" });
    expect(row.textContent).toContain("25%");
    expect((screen.getByRole("button", { name: /正在导入/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
