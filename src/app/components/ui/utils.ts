import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// theme.css 自定义的字号工具类（text-body-sm 等）。tailwind-merge 默认把不认识的 text-* 当成文字颜色，
// 会和 text-primary 等互相覆盖；登记进 font-size 分组后字号与颜色并存，字号之间仍由后写的覆盖。
// theme.css 增删这类工具类时同步这里，utils.spec.ts 会逐个核对。
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["label-caps", "body-md", "body-sm", "mono-md", "mono-sm", "heading-xl"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
