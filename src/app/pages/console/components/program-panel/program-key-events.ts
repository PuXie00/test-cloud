// React 捕获阶段也会收到节目弹窗经 Portal 发出的键盘事件。
// 仅供时间轴识别事件归属，保留原生按键和窗口的其他监听器。
export const programKeyEvents = new WeakSet<KeyboardEvent>();
