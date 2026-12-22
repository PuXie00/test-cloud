import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { GreasedLineMesh } from "@babylonjs/core/Meshes/GreasedLine/greasedLineMesh";
import {
  createSelectionBoxHelper,
  disposeSelectionBoxHelper,
  setBoxHelperColor,
  updateSelectionBoxHelper,
} from "../objects/SelectionBoxHelper";

export type TransformNodeLookup = (id: string) => TransformNode | undefined;

export class SelectionBoxManager {
  private boxes = new Map<string, GreasedLineMesh>();
  private motorBoxes = new Map<string, GreasedLineMesh>();
  private colorHex: string;

  constructor(
    private readonly getObject: TransformNodeLookup,
    colorHex: string,
    /** 轴的选中框不跟主色走：已绑定的轴标签就是主色 */
    private readonly motorColorHex: string,
  ) {
    this.colorHex = colorHex;
  }

  syncObjects(ids: string[], lookup?: TransformNodeLookup): void {
    this.syncBoxSet(ids, this.boxes, lookup ?? this.getObject, this.colorHex);
  }

  syncMotors(ids: string[], lookup: TransformNodeLookup): void {
    this.syncBoxSet(ids, this.motorBoxes, lookup, this.motorColorHex);
  }

  private syncBoxSet(
    ids: string[],
    boxes: Map<string, GreasedLineMesh>,
    lookup: TransformNodeLookup,
    colorHex: string,
  ): void {
    const next = new Set(ids);

    for (const [id, box] of boxes) {
      if (!next.has(id)) {
        disposeSelectionBoxHelper(box);
        boxes.delete(id);
      }
    }

    for (const id of ids) {
      if (boxes.has(id)) {
        continue;
      }
      const object = lookup(id);
      if (!object) {
        continue;
      }
      boxes.set(id, createSelectionBoxHelper(object, colorHex, id));
    }
  }

  update(): void {
    if (this.boxes.size === 0 && this.motorBoxes.size === 0) {
      return;
    }
    for (const box of this.boxes.values()) {
      updateSelectionBoxHelper(box);
    }
    for (const box of this.motorBoxes.values()) {
      updateSelectionBoxHelper(box);
    }
  }

  setColor(colorHex: string): void {
    this.colorHex = colorHex;
    for (const box of this.boxes.values()) {
      setBoxHelperColor(box, colorHex);
    }
  }

  dispose(): void {
    for (const box of this.boxes.values()) {
      disposeSelectionBoxHelper(box);
    }
    this.boxes.clear();
    for (const box of this.motorBoxes.values()) {
      disposeSelectionBoxHelper(box);
    }
    this.motorBoxes.clear();
  }
}
