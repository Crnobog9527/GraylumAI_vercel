/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Shared by the manual and simulation workspace fixtures. Only setData publishes the reply to readers.
export const confirmationMutation = `
  trpc.opc.confirmStep = {useMutation: () => ({mutateAsync: async input => {
    writes.push(input);
    if (window.holdConfirm) await new Promise(resolve => { window.finishConfirm = resolve; });
    if (window.anotherPositionWriter) return {ok:false,reason:'changed'};
    if (window.loseConfirmation) { window.loseConfirmation = false; throw new Error('unknown'); }
    const id = input.stepId;
    const next = structuredClone(draft);
    const step = next.snapshot.steps[id];
    if (input.expectedVersion !== step.version || input.expectedReviewVersion !== step.reviewVersion) throw new Error('stale');
    step.valid = true;
    step.version += 2;
    step.reviewVersion += 2;
    next.information[id].values = input.values;
    step.body = next.information[id].schema.filter(f=>input.values[f.id].value)
      .map(f=>f.title+'\\n'+input.values[f.id].value).join('\\n\\n');
    return {ok:true,draft:next};
  }})};
`;
