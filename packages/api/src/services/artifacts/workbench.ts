/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { intakeAllowed, positionsOn, simulationAllowed, simulationRegistration } from '../firstLoopAccess';
import { pickerVisibleModules } from '../skills/databaseSource';
import {throwIfContentErased} from '../accountErasure/content';
import { z } from "zod";
import { DatabaseReadError } from "../../lib/databaseReadError";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isEmailVerified } from "../../lib/auth";
import { databaseArtifactStore, commandSchema } from "./store";
import { workflowSchema } from "./workflow";
import { databaseBilledResearchStore, databaseResearchStore } from "../research/store";
import {
  publicWorkflowSchema,
  projectSchema,
  roundSchema,
  snapshotSchema,
  reportSchema,
  reportMarkdown,
} from "./public";
import { researchIdentity } from '../research/agentKey';
import { isPositioningWorkflow } from '../opc/positioningWorkflow';
import { tavilyCapabilities, tavilyParameters } from '../research/tavilyContract';
const uuid = z.string().uuid();
export const webCommandSchema = z.discriminatedUnion("action", [
  commandSchema.options[2],
  commandSchema.options[2].omit({ evidenceIds: true }).extend({
    action: z.literal("saveCandidate"),
    candidateId: uuid,
  }),
  commandSchema.options[4],
  commandSchema.options[5].extend({
    expectedSteps: z
      .record(
        z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
        z
          .object({
            version: z.number().int().nonnegative(),
            reviewVersion: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 32),
  }),
  commandSchema.options[6],
  commandSchema.options[7].extend({stepId:z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),query:z.string().min(1).max(200).refine(value=>value===value.trim())}),
  commandSchema.options[8],
  commandSchema.options[9],
]);
export const startSchema = z
  .object({
    projectId: uuid,
    roundId: uuid,
    requestId: uuid,
    registration: z.string().max(100).optional(),
    fromRoundId: uuid.optional(),
    upgrade: z.literal(true).optional(),
    account: z.string().max(160).nullable().optional(),
  })
  .strict();
const registrationSchema = z.object({
  id: z.string(),
  label: z.string(),
  moduleId: uuid,
  skillId: uuid,
  revisionId: uuid,
  packageHash: z.string(),
  workflow: workflowSchema,
  accounts: z.array(z.string()),
});
const resolvedSchema = z.object({
  moduleId: uuid,
  skillId: uuid,
  account: z.string().nullable(),
  revisionId: uuid,
  workflow: workflowSchema,
});
/**
 * `verifiedActorId`: the signed-in account a tRPC procedure has already verified for this request (login and verified
 * email, protectedProcedure). With it the session is not asked again before every query; without it (scripts, tests and
 * callers that hold only the clients) the session is verified here.
 */
export function workbenchService(
  userClient: SupabaseClient,
  privateClient: SupabaseClient | null,
  verifiedActorId?: string,
) {
  async function actor() {
    if (typeof window !== "undefined" || !privateClient)
      throw new Error("ARTIFACT_UNAVAILABLE");
    if (verifiedActorId) return verifiedActorId;
    const auth = await userClient.auth.getUser();
    if (auth.error || !auth.data.user || !isEmailVerified(auth.data.user))
      throw new Error("ARTIFACT_DENIED");
    return auth.data.user.id;
  }
  async function query(action: string, projectId?: string, roundId?: string) {
    const id = await actor();
    const { data, error } = await privateClient!
      .rpc("artifact_query", {
        p_actor_id: id,
        p_action: action,
        p_project_id: projectId ?? null,
        p_round_id: roundId ?? null,
      })
      .abortSignal(AbortSignal.timeout(10000));
    throwIfContentErased(error);
    if (error)
      throw new DatabaseReadError(
        error.code === "42501" ? "ARTIFACT_DENIED" : "ARTIFACT_UNAVAILABLE", error.code,
      );
    return data;
  }
  /** `onRaw` receives the rows as the database answered them: the parsed registrations drop workflow fields a caller may need. */
  const catalog = async (moduleId?:string, onRaw?:(rows:unknown)=>void, pickerRead = false) => {
    let raw:unknown;
    if(moduleId){
      const actorId=await actor();
      const result=await privateClient!.rpc('artifact_module_catalog',{p_actor_id:actorId,p_module_id:uuid.parse(moduleId)}).abortSignal(AbortSignal.timeout(10000));
      if(result.error)throw new DatabaseReadError(result.error.code==='42501'?'ARTIFACT_DENIED':'ARTIFACT_UNAVAILABLE',result.error.code);
      raw=result.data;
    } else raw=await query('catalog');
    onRaw?.(raw);
    const registrations = registrationSchema
      .array()
      .parse(raw).filter(row => row.id !== simulationRegistration && row.workflow.id !== simulationRegistration);
    if (!registrations.length) return registrations;
    if (pickerRead) {
      const page = await pickerVisibleModules(userClient);
      if (!page.error) {
        const ids = new Set(page.data.map(row => row.id));
        // A full chooser page cannot establish that a missing registration is invisible.
        if (page.data.length < 64 || registrations.every(row => ids.has(row.moduleId))) {
          return registrations.filter(row => ids.has(row.moduleId));
        }
      }
    }
    const visible = await userClient
      .from("modules")
      .select("id,active")
      .in("id", [...new Set(registrations.map((r) => r.moduleId))])
      .eq("active", true);
    if (visible.error) throw new DatabaseReadError("ARTIFACT_UNAVAILABLE", visible.error.code);
    const ids = new Set((visible.data ?? []).map((r) => r.id));
    return registrations.filter((r) => ids.has(r.moduleId));
  };
  const resolve = async (projectId: string, roundId: string) =>
    resolvedSchema.parse(
      await query("resolve", uuid.parse(projectId), uuid.parse(roundId)),
    );
  async function store(projectId: string, roundId: string) {
    const s = await resolve(projectId, roundId);
    return databaseArtifactStore({
      userClient,
      privateClient,
      ...s,
      registrations: {
        fixed: { revisionId: s.revisionId, workflow: s.workflow },
      },
    });
  }
  return {
    async catalog(moduleId?:string, onRaw?:(rows:unknown)=>void, pickerRead = false) {
      return (await catalog(moduleId, onRaw, pickerRead)).map((r) => ({
        id: r.id,
        label: r.label,
        moduleId: r.moduleId,
        skillId: r.skillId,
        revisionId: r.revisionId,
        packageHash: r.packageHash,
        workflow: publicWorkflowSchema.parse(r.workflow),
        accounts: r.accounts,
      }));
    },
    async projects() {
      return projectSchema.array().parse(await query("projects"));
    },
    /**
     * LEGACY-CLOSE: a project the old /workbench created (not a positioning draft or one of its
     * account, result or topic works). artifact_query 'projects' lists exactly these (0107/0134).
     */
    async isLegacyProject(projectId: string) {
      const id = uuid.parse(projectId);
      const listed = z.object({ projectId: uuid }).passthrough().array().parse(await query("projects"));
      return listed.some((p) => p.projectId === id);
    },
    async rounds(projectId: string) {
      return roundSchema
        .array()
        .parse(await query("rounds", uuid.parse(projectId)));
    },
    async read(projectId: string, roundId: string) {
      return snapshotSchema.parse(
        await query("read", uuid.parse(projectId), uuid.parse(roundId)),
      );
    },
    async start(input: z.infer<typeof startSchema>, moduleId?:string) {
      const v = startSchema.parse(input);
      const prior = v.fromRoundId
        ? await resolve(v.projectId, v.fromRoundId)
        : null;
      if ((v.upgrade && !prior) || (!v.upgrade && prior && v.registration))
        throw new Error("ARTIFACT_INVALID_WORKFLOW");
      const entry =
        prior && !v.upgrade
          ? prior
          : (await catalog(moduleId)).find((r) => r.id === v.registration);
      if (!entry) throw new Error("ARTIFACT_UNAVAILABLE");
      // Owner 2026-10-13 (CONTENT-CONVERSATION-DRIVEN G): only a positioning Skill opens a guided step workspace.
      // Any other Skill is used in free chat, where its steps are a work guide; a new round (first, next or upgrade)
      // of such a workflow is refused here, the one remaining entry that could start one.
      if (!isPositioningWorkflow(entry.workflow)) throw new Error("ARTIFACT_INVALID_WORKFLOW");
      if (
        prior &&
        (entry.moduleId !== prior.moduleId || entry.skillId !== prior.skillId)
      )
        throw new Error("ARTIFACT_DENIED");
      const account = prior ? prior.account : (v.account ?? null);
      // Initial catalog preflight only. The SQL round-insert guard atomically
      // checks live account authorization for every new social round, including
      // prior/upgrade paths and callers of the underlying transaction store.
      if (
        !prior &&
        entry.workflow.kind === "social" &&
        (!("accounts" in entry) || !entry.accounts.includes(account ?? ""))
      )
        throw new Error("ARTIFACT_DENIED");
      const s = databaseArtifactStore({
        userClient,
        privateClient,
        ...entry,
        registrations: {
          selected: { revisionId: entry.revisionId, workflow: entry.workflow },
        },
      });
      return z.object({ roundId: uuid }).parse(
        await s.start({
          projectId: v.projectId,
          roundId: v.roundId,
          requestId: v.requestId,
          registration: "selected",
          account,
          fromRoundId: v.fromRoundId,
        }),
      );
    },
    async execute(input: z.infer<typeof webCommandSchema>) {
      const v = webCommandSchema.parse(input);
      if (v.action === "publish" || v.action === "saveCandidate") {
        const fixed = await resolve(v.projectId, v.roundId),
          id = await actor();
        // Resolve the immutable workflow on the server. Re-check even for a replay after revocation.
        if (fixed.workflow.id === simulationRegistration && !await simulationAllowed(privateClient!, id)) {
          throw new Error('ARTIFACT_DENIED');
        }
        const visible = await userClient
          .from("modules")
          .select("id,active")
          .eq("id", fixed.moduleId)
          .eq("active", true)
          .single();
        if (visible.error || visible.data?.id !== fixed.moduleId)
          throw new Error("ARTIFACT_DENIED");
        const enroll = v.action === "publish" && fixed.workflow.id === simulationRegistration &&
          positionsOn() && await intakeAllowed(privateClient!, id, true);
        const result = await privateClient!
          .rpc(
            v.action !== "publish" ? "artifact_save_candidate" :
              enroll ? "growth_publish_first_position" : "artifact_publish_current",
            {
              p_actor_id: id,
              p_module_id: fixed.moduleId,
              p_skill_id: fixed.skillId,
              p_project_id: v.projectId,
              p_round_id: v.roundId,
              p_request_id: v.requestId,
              ...(v.action === "publish"
                ? { p_expected_steps: v.expectedSteps }
                : {
                    p_step_id: v.stepId,
                    p_candidate_id: v.candidateId,
                    p_expected_version: v.expectedVersion,
                    p_body: v.body,
                  }),
            },
          )
          .abortSignal(AbortSignal.timeout(10000));
        if (enroll && result.error?.message === "REPORT_MEMBERSHIP_REQUIRED")
          throw new Error("REPORT_MEMBERSHIP_REQUIRED");
        if (result.error)
          throw new Error(
            result.error.code === "42501"
              ? "ARTIFACT_DENIED"
              : result.error.message === "save conflict"
                ? "ARTIFACT_VERSION_CONFLICT"
                : v.action === "saveCandidate" && ["candidate input changed", "candidate provenance changed", "summary dismissed"].includes(result.error.message)
                  ? "ARTIFACT_CANDIDATE_INVALIDATED"
                : result.error.code === "P0001"
                  ? "ARTIFACT_REVIEW_REQUIRED"
                  : "ARTIFACT_UNAVAILABLE",
          );
      } else {
        const target = await store(v.projectId, v.roundId);
        if (v.action === "researchEvidence") {
          const existing = await databaseResearchStore(privateClient!, await actor()).get(v.planId,v.operationId);
          if(existing?.identityHash!==researchIdentity(tavilyCapabilities[0],tavilyParameters(v.query),{projectId:v.projectId,roundId:v.roundId,stepId:v.stepId}))throw new Error('ARTIFACT_EVIDENCE_UNAVAILABLE');
          const result = await databaseBilledResearchStore(privateClient!, await actor())
            .get(v.planId, v.operationId);
          if (result?.state !== "succeeded" || !result.result || result.resultAccess === "restricted")
            throw new Error("ARTIFACT_EVIDENCE_UNAVAILABLE");
        }
        if(v.action==='researchEvidence'){const {query,stepId,...adoption}=v;void query;void stepId;await target.execute(adoption);}else await target.execute(v);
      }
      return { accepted: true };
    },
    async report(projectId: string, roundId: string) {
      return reportSchema.parse(
        await (
          await store(projectId, roundId)
        ).execute({ action: "report", projectId, roundId }),
      );
    },
    async export(projectId: string, roundId: string) {
      const report = reportSchema.parse(
        await (
          await store(projectId, roundId)
        ).execute({ action: "report", projectId, roundId }),
      );
      return {
        filename: `report-v${report.version ?? 0}.md`,
        markdown: reportMarkdown(report),
      };
    },
  };
}
