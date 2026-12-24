import { useEffect, useMemo, useState } from "react";
import type { DisplayAttribute } from "@shared/config";
import { getExtendedStateAttrs, preloadMotorModelConfigs } from "../../hooks/motor-config";
import { FIXED_AXIS_FIELD_IDS, type MotorMonitorSnapshot } from "./monitor-data";

/** 型号特有的读数（如称重）：各型号描述文件里标了要显示、又不在固定列里的，排在两个电机列表的固定列后面 */
export const useExtendedMotorAttrs = (motors: readonly { productModel: string }[]): DisplayAttribute[] => {
  const [catalogReady, setCatalogReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void preloadMotorModelConfigs().then(() => {
      if (!cancelled) setCatalogReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const models = [...new Set(motors.map((motor) => motor.productModel))].join("\n");
  return useMemo(
    () => (catalogReady ? getExtendedStateAttrs(models.split("\n")) : []).filter((attr) => !FIXED_AXIS_FIELD_IDS.has(attr.id)),
    [catalogReady, models],
  );
};

/** 称重有自己的字段，其余在扩展读数里 */
export const extendedMotorValue = (
  motor: Pick<MotorMonitorSnapshot, "actualWeight" | "extras">,
  attr: Pick<DisplayAttribute, "id">,
): number | undefined =>
  (attr.id === "actualWeight" ? motor.actualWeight : null) ?? motor.extras[attr.id];
