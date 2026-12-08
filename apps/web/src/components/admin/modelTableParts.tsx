/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { AlertTriangle, Bot, Brain, Check, Globe, Sparkles, Zap } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { TableCell } from '@/components/ui/table';

export const providerIcons = { anthropic: Sparkles, google: Brain, openai: Zap, custom: Bot, builtin: Globe };

export const providerColors: Record<string, string> = {
  anthropic: 'bg-amber-500/20 text-amber-400',
  openai: 'bg-emerald-500/20 text-emerald-400',
  google: 'bg-blue-500/20 text-blue-400',
  custom: 'bg-violet-500/20 text-violet-400',
  builtin: 'bg-cyan-500/20 text-cyan-400',
};

/** BILL-ACTUAL PR-4: whether a conversation can use an enabled model, and the plain reason when not. */
export type ModelAdmission = { available: boolean; reason: string | null };

/** The "对话可用" cell of the model table: a disabled model, or one without a verdict, shows a dash. */
export function ModelAdmissionCell({ id, active, admission }: { id: string; active: boolean; admission?: ModelAdmission | null }) {
  return (
    <TableCell className="max-w-[240px]">
      {active && admission ? (
        <div data-testid={`admin-model-admission-${id}`}>
          <Badge className={admission.available ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}>
            {admission.available
              ? <><Check className="h-3 w-3 mr-1" />可用</>
              : <><AlertTriangle className="h-3 w-3 mr-1" />不可用</>}
          </Badge>
          {admission.reason && (
            <p className="mt-1 text-xs whitespace-normal" style={{ color: 'var(--text-secondary)' }}>{admission.reason}</p>
          )}
        </div>
      ) : <span style={{ color: 'var(--text-disabled)' }}>—</span>}
    </TableCell>
  );
}
