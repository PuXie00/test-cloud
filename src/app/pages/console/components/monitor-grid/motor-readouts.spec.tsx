// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MotorName, MotorStatusCell, MotorText, formatMotorPosition, formatMotorReadout, motorReadoutUnit } from "./motor-readouts";

afterEach(cleanup);

const motor = {
  actualLoadRate: 6.14, actualTemperature: 36.4, actualSpeed: 12.34, actualPosition: 1234.56, actualTorque: -0.3, rotary: false,
};

describe("电机读数的写法", () => {
  it("负载率一位小数，温度、力矩取整，位置、速度到 0.1；没有读数写「—」", () => {
    const text = (key: Parameters<typeof formatMotorReadout>[1]) => formatMotorReadout(motor, key, "mm");
    expect([text("actualLoadRate"), text("actualTemperature"), text("actualSpeed"), text("actualPosition"), text("actualTorque")])
      .toEqual(["6.1%", "36°", "12.3", "1234.6", "0%"]);
    expect(formatMotorReadout({ ...motor, actualPosition: null }, "actualPosition", "mm")).toBe("—");
  });

  it("位置、速度和列名里的单位随会话单位换算", () => {
    expect(formatMotorReadout({ ...motor, actualPosition: 1500 }, "actualPosition", "m")).toBe("1.5");
    expect(formatMotorReadout({ ...motor, actualSpeed: 1500 }, "actualSpeed", "m")).toBe("1.5");
    expect(["mm", "m"].map((unit) => motorReadoutUnit("actualPosition", unit as "mm"))).toEqual(["mm", "m"]);
    expect(["mm", "m"].map((unit) => motorReadoutUnit("actualSpeed", unit as "mm"))).toEqual(["mm/s", "m/s"]);
    expect(motorReadoutUnit("actualTorque", "mm")).toBeUndefined();
  });

  it("旋转轴是角度，不按长度换算，自己带单位", () => {
    const rotary = { ...motor, rotary: true, actualPosition: 90, actualSpeed: -12.5 };
    expect(formatMotorReadout(rotary, "actualPosition", "m")).toBe("90°");
    expect(formatMotorReadout(rotary, "actualSpeed", "m")).toBe("-12.5°/s");
  });

  it("速度带方向的负号；静止时在 0 附近抖动不显示 -0", () => {
    const speed = (actualSpeed: number, unit: "mm" | "m" = "mm") => formatMotorReadout({ ...motor, actualSpeed }, "actualSpeed", unit);
    expect([speed(-123.4), speed(-0.1), speed(-0.04), speed(-0.04, "m")]).toEqual(["-123.4", "-0.1", "0", "0"]);
  });

  it("需要时固定小数位", () => {
    expect([formatMotorPosition(1240, false, "mm", false), formatMotorPosition(1240, false, "m", false)]).toEqual(["1240.0", "1.2400"]);
  });
});

describe("电机名称和状态", () => {
  it("名称写吊几和编号，型号名悬停可见；没绑定物体的只有编号", () => {
    const { container, rerender } = render(<MotorName motor={{ id: 107, displayName: "500KG-C-7", hoistLabel: "吊3" }} alarmed={false} />);
    expect(container.textContent).toBe("吊3 #107");
    expect((container.firstElementChild as HTMLElement).title).toBe("500KG-C-7");
    rerender(<MotorName motor={{ id: 107, displayName: "500KG-C-7", hoistLabel: null }} alarmed={false} />);
    expect(container.textContent).toBe("#107");
  });

  it("报警码跟在「报警」后面，离线的不写", () => {
    const { container, rerender } = render(<MotorStatusCell motor={{ live: true, axisStatus: 2, driveAlarmCode: 29952 }} />);
    expect(container.textContent).toBe("报警29952");
    rerender(<MotorStatusCell motor={{ live: true, axisStatus: 1, driveAlarmCode: 0 }} />);
    expect(container.textContent).toBe("报警");
    rerender(<MotorStatusCell motor={{ live: false, axisStatus: 1, driveAlarmCode: 9 }} />);
    expect(container.textContent).toBe("断电");
  });

  it("超限标黄，在红底的报警行上也一样", () => {
    const { container } = render(<><MotorText alarmed={false} warn>1</MotorText><MotorText alarmed warn>2</MotorText></>);
    for (const value of container.children) expect(value.className).toContain("text-warning");
  });
});
