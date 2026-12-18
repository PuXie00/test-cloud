import { useState, type FormEvent } from "react";
import { Button } from "@/app/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { Input } from "@/app/components/ui/input";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import {
  formatLengthFamilyValue,
  resolveDisplayPrecision,
  toCanonicalLengthValue,
  toDisplayLengthValue,
} from "@/app/project/display-length-units";
import { MAX_PROJECT_COORDINATE_DECIMALS, roundProjectCoordinate } from "@/app/project/project-quantity";
import { DISPLAY_AXES } from "@/app/viz3d/display-axes";
import { modelArrayInputError, type ModelArrayOptions } from "../model-array";
import { OBJECT_PASTE_OFFSET_MM, type Vec3Mm } from "../object-clipboard";

const FIELDS = [
  { key: "translation", label: "移动步长" },
  { key: "rotation", label: "旋转步长" },
  { key: "pivot", label: "旋转中心" },
] as const;

type ModelArrayPrompt = {
  sourceCount: number;
  availableIds: number;
  pivot: Vec3Mm;
};

type ModelArrayDialogProps = {
  prompt: ModelArrayPrompt | null;
  onClose: () => void;
  onGenerate: (options: ModelArrayOptions) => string | null;
};

const readNumber = (input: string) => input.trim() ? Number(input) : NaN;
const vectorFrom = (entries: Record<keyof Vec3Mm, string>, scale = (value: number) => value): Vec3Mm => ({
  x: scale(readNumber(entries.x)),
  y: scale(readNumber(entries.y)),
  z: scale(readNumber(entries.z)),
});

function ModelArrayForm({ prompt, onClose, onGenerate }: Omit<ModelArrayDialogProps, "prompt"> & { prompt: ModelArrayPrompt }) {
  const unit = useSessionDisplayLengthUnit();
  const displayValue = (mm: number) =>
    formatLengthFamilyValue(mm, "mm", unit, { canonicalPrecision: MAX_PROJECT_COORDINATE_DECIMALS });
  const [values, setValues] = useState(() => ({
    translation: { x: displayValue(OBJECT_PASTE_OFFSET_MM.x), y: "0", z: "0" },
    rotation: { x: "0", y: "0", z: "0" },
    pivot: { x: displayValue(prompt.pivot.x), y: displayValue(prompt.pivot.y), z: displayValue(prompt.pivot.z) },
  }));
  const maxCopies = Math.floor(prompt.availableIds / prompt.sourceCount);
  const [copies, setCopies] = useState(() => String(Math.min(3, Math.max(1, maxCopies))));
  const [submitError, setSubmitError] = useState<string | null>(null);
  const toMm = (value: number) => {
    const mm = toCanonicalLengthValue(value, unit);
    return Number.isFinite(mm) ? roundProjectCoordinate(mm) : NaN;
  };
  const options = {
    translation: vectorFrom(values.translation, toMm),
    rotation: vectorFrom(values.rotation),
    pivot: vectorFrom(values.pivot, toMm),
    copies: readNumber(copies),
  };
  const invalid = modelArrayInputError(options, prompt.sourceCount, prompt.availableIds);
  const setValue = (key: keyof typeof values, axis: keyof Vec3Mm, value: string) => {
    setValues((previous) => ({ ...previous, [key]: { ...previous[key], [axis]: value } }));
    setSubmitError(null);
  };
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (invalid) return;
    const error = onGenerate(options);
    if (error) setSubmitError(error);
    else onClose();
  };

  return (
    <form className="space-y-4" noValidate onSubmit={handleSubmit}>
      <div className="grid grid-cols-1 items-center gap-2 min-[520px]:grid-cols-3 sm:grid-cols-[6rem_repeat(3,minmax(0,1fr))]">
        <span className="hidden sm:block" />
        {DISPLAY_AXES.map(({ scene, letter }) => <span key={scene} className="hidden text-center font-mono text-body-sm text-muted-foreground sm:block">{letter}</span>)}
        {FIELDS.map(({ key, label }) => {
          const isRotation = key === "rotation";
          return (
            <div key={key} role="group" aria-label={label} className="contents">
              <span className="text-body-sm min-[520px]:col-span-3 sm:col-span-1">{label}</span>
              {DISPLAY_AXES.map(({ scene: axis, letter }) => (
                <div key={axis} className="min-w-0">
                  <span className="text-body-sm text-muted-foreground sm:hidden">{letter}</span>
                  <Input
                    aria-label={`${label} ${letter}`}
                    type="number"
                    inputMode="decimal"
                    showStepper
                    autoFocus={key === "translation" && axis === "x"}
                    step={isRotation ? 1 : toDisplayLengthValue(10, unit)}
                    precision={isRotation ? 1 : resolveDisplayPrecision(MAX_PROJECT_COORDINATE_DECIMALS, unit)}
                    unit={isRotation ? "°" : unit}
                    value={values[key][axis]}
                    onChange={(event) => setValue(key, axis, event.target.value)}
                  />
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <div className="grid grid-cols-[6rem_minmax(0,12rem)] items-center gap-2">
        <label htmlFor="model-array-copies" className="text-body-sm">副本组数</label>
        <Input
          id="model-array-copies"
          type="number"
          showStepper
          inputMode="numeric"
          min={1}
          max={maxCopies}
          value={copies}
          onChange={(event) => {
            setCopies(event.target.value);
            setSubmitError(null);
          }}
        />
      </div>
      <p className="text-body-sm text-muted-foreground">
        {invalid ?? `每组 ${prompt.sourceCount} 个模型，共生成 ${options.copies * prompt.sourceCount} 个副本。`}
      </p>
      {submitError && <p role="alert" className="text-body-sm text-destructive">{submitError}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>取消</Button>
        <Button type="submit" disabled={invalid !== null}>生成阵列</Button>
      </DialogFooter>
    </form>
  );
}

export function ModelArrayDialog({ prompt, onClose, onGenerate }: ModelArrayDialogProps) {
  return (
    <Dialog open={prompt !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto bg-card sm:max-w-[44rem]">
        <DialogHeader>
          <DialogTitle>模型阵列</DialogTitle>
          <DialogDescription>每组绕指定的世界坐标中心增加旋转，再按 XYZ 位移排布。原模型保留。</DialogDescription>
        </DialogHeader>
        {prompt && <ModelArrayForm prompt={prompt} onClose={onClose} onGenerate={onGenerate} />}
      </DialogContent>
    </Dialog>
  );
}
