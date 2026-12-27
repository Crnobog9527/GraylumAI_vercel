/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { Button } from "@/components/ui/button";
import { PlatformPosition } from "@/components/workspace-v3/platform-position";

type Versions = Record<string, { version: number; reviewVersion: number }>;

// Both paths confirm the steps the user saw. Publication only opens the next consent prompt, never a model call.
export function WorkflowPublish({ businessId, draftId, roundId, steps, disabled, onSaved, publish }: {
  businessId?: string; draftId: string; roundId: string; steps: Versions; disabled: boolean;
  onSaved: () => void; publish: (versions: Versions) => void;
}) {
  const expectedSteps = Object.fromEntries(Object.entries(steps).map(([k, v]) =>
    [k, { version: v.version, reviewVersion: v.reviewVersion }]));
  return businessId ? <PlatformPosition businessId={businessId} disabled={disabled} onSaved={onSaved}
    report={{ action: "workflow", draftId, roundId, expectedSteps }} /> :
    <Button disabled={disabled} onClick={() => publish(expectedSteps)}>确认正式定位</Button>;
}
