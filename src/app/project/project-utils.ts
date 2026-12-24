export const formatProjectModifiedAt = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

const versionDate = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" });
const versionWeekday = new Intl.DateTimeFormat("zh-CN", { weekday: "long" });

/** 恢复版本时用的完整时间：2026年12月24日 星期四 18:52 */
export const formatVersionMoment = (date: Date): string =>
  `${versionDate.format(date)} ${versionWeekday.format(date)} ${formatProjectModifiedAt(date).slice(-5)}`;
