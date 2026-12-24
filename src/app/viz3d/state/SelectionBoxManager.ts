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
  private colorHex: string;

  constructor(
    private readonly getObject: TransformNodeLookup,
    colorHex: string,
  ) {
    this.colorHex = colorHex;
  }

  syncObjects(ids: string[], lookup: TransformNodeLookup = this.getObject): void {
    const next = new Set(ids);

    for (const [id, box] of this.boxes) {
      if (!next.has(id)) {
        disposeSelectionBoxHelper(box);
        this.boxes.delete(id);
      }
    }

    for (const id of ids) {
      if (this.boxes.has(id)) {
        continue;
      }
      const object = lookup(id);
      if (!object) {
        continue;
      }
      this.boxes.set(id, createSelectionBoxHelper(object, this.colorHex, id));
    }
  }

  update(): void {
    for (const box of this.boxes.values()) {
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
  }
}
