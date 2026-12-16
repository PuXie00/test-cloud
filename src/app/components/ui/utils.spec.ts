import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cn } from "./utils";

/** theme.css 里设置了 font-size 的 .text-* 工具类，如 text-body-sm */
const themeFontSizeClasses = Array.from(
  readFileSync(path.resolve(__dirname, "../../../styles/theme.css"), "utf8").matchAll(
    /\.(text-[\w-]+)\s*\{[^}]*\bfont-size\s*:/g,
  ),
  (match) => match[1],
);

describe("cn", () => {
  it("自定义字号与文字颜色并存", () => {
    expect(cn("text-body-sm", "text-primary")).toBe("text-body-sm text-primary");
    expect(cn("text-mono-sm text-warning")).toBe("text-mono-sm text-warning");
    expect(cn("text-muted-foreground", "text-label-caps")).toBe("text-muted-foreground text-label-caps");
  });

  it("字号之间仍由后写的覆盖", () => {
    expect(cn("text-body-sm", "text-body-md")).toBe("text-body-md");
    expect(cn("text-sm", "text-body-sm")).toBe("text-body-sm");
    expect(cn("text-body-sm", "text-xs")).toBe("text-xs");
  });

  it("颜色之间仍由后写的覆盖", () => {
    expect(cn("text-body-sm text-primary", "text-warning")).toBe("text-body-sm text-warning");
  });

  it("能从 theme.css 读到自定义字号", () => {
    expect(themeFontSizeClasses).toContain("text-body-sm");
  });

  it.each(themeFontSizeClasses)("theme.css 的 %s 已登记为字号", (fontSizeClass) => {
    expect(cn(fontSizeClass, "text-primary")).toBe(`${fontSizeClass} text-primary`);
    expect(cn("text-xs", fontSizeClass)).toBe(fontSizeClass);
  });
});
