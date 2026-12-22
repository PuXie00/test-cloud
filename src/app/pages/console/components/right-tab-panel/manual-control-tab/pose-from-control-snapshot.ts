import type { ModelPose } from "@/app/project/action-sequence/types";
import { DIMENSION_KEY_TO_VIRTUAL_AXIS } from "@/app/project/manual-jog";
import type { VirtualAxisId, VirtualAxisValues } from "@/app/project/project-document-types";
import { shadowBaseValues } from "../../../hooks/go-ready";
import type {
  ControlledObjectDescriptor,
  ControlledObjectSnapshot,
} from "../../monitor-grid/monitor-data";

/**
 * Capture pose from control telemetry: live h / p / y become v1 / v2 / v3 for the object's
 * enabled axes (descriptor dimensions, in v1→v3 order); axes the object doesn't have stay 0.
 */
export const poseFromControlSnapshot = (
  snapshot: Pick<ControlledObjectSnapshot, "positions"> & {
    descriptor: Pick<ControlledObjectDescriptor, "dimensions">;
  },
): ModelPose => {
  const axisCount = snapshot.descriptor.dimensions.length;
  const live = snapshot.positions;
  return {
    v1: axisCount >= 1 ? (live?.h ?? 0) : 0,
    v2: axisCount >= 2 ? (live?.p ?? 0) : 0,
    v3: axisCount >= 3 ? (live?.y ?? 0) : 0,
  };
};

/** 离线时没有实际位置：存影子，没设影子的物体存它在 3D 里停着的位置 */
export const poseFromShadow = (
  snapshot: Pick<ControlledObjectSnapshot, "live" | "positions" | "lastPositions"> & {
    descriptor: Pick<ControlledObjectDescriptor, "dimensions">;
  },
  shadow: VirtualAxisValues | undefined,
): ModelPose => {
  const axes = snapshot.descriptor.dimensions
    .map((dimension) => DIMENSION_KEY_TO_VIRTUAL_AXIS[dimension.key])
    .filter((axis): axis is VirtualAxisId => axis !== undefined);
  const values = { ...shadowBaseValues(snapshot, axes), ...shadow };
  const pick = (axis: VirtualAxisId) => (axes.includes(axis) ? (values[axis] ?? 0) : 0);
  return { v1: pick("v1"), v2: pick("v2"), v3: pick("v3") };
};
