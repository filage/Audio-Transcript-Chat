import { analyzeChunk, combineAnalysis, partitionTranscript, type AnalysisResult, type IndexedSegment } from "../analysis.js";
import type { WhisperSegment } from "../ml.js";
import { draftClaims, reviewClaims, reviseClaims, verifiedAnalysis } from "./review.js";
import { ModelProviderError } from "../openrouter.js";

export type AgentEvent = {
  role: "manager" | "analyst" | "reviewer";
  part: number;
  action: "assigned" | "drafted" | "reviewed" | "returned" | "revised" | "accepted" | "failed";
  detail: string;
};

export type AgentAudit = {
  status: "verified" | "partial" | "unavailable";
  accepted: number;
  revised: number;
  omitted: number;
  failures: number;
  error?: string;
  events: AgentEvent[];
};

const defaultAgents = { analyzeChunk, reviewClaims, reviseClaims };

async function coordinateChunk(
  segments: IndexedSegment[],
  part: number,
  language: string | undefined,
  timed: boolean,
  events: AgentEvent[],
  agents: typeof defaultAgents,
) {
  let stage: AgentEvent["role"] = "manager";
  const log = (action: AgentEvent["action"], detail: string) => events.push({ role: stage, part, action, detail });
  let draft: AnalysisResult | undefined;
  let claims: ReturnType<typeof draftClaims> = [];
  let accepted: Array<{ claim: (typeof claims)[number]; evidence: Awaited<ReturnType<typeof reviewClaims>>[number]["evidence"] }> = [];
  let revised = 0;
  let failed = false;
  let setupError: string | undefined;

  try {
    log("assigned", "Передал фрагмент аналитику.");
    stage = "analyst";
    draft = await agents.analyzeChunk(segments, language);
    claims = draftClaims(draft);
    log("drafted", `Подготовил выводов: ${claims.length}.`);
    stage = "reviewer";
    const decisions = await agents.reviewClaims(claims, segments);
    const byId = new Map(decisions.map((decision) => [decision.id, decision]));
    const pending = claims.filter((claim) => byId.get(claim.id)?.verdict === "revise");
    accepted = claims.flatMap((claim) => {
      const decision = byId.get(claim.id);
      return decision?.verdict === "supported" ? [{ claim, evidence: decision.evidence }] : [];
    });
    const omitted = claims.length - pending.length - accepted.length;
    log("reviewed", `Подтвердил ${accepted.length}, вернул ${pending.length}, отклонил ${omitted}.`);

    if (pending.length) {
      stage = "manager";
      const feedback = pending.map((claim) => byId.get(claim.id)!);
      log("returned", `Вернул аналитику ${pending.length} пунктов. ${feedback[0].reason}`);
      stage = "analyst";
      const revisions = await agents.reviseClaims(pending, feedback, segments);
      log("revised", `Подготовил исправленных выводов: ${revisions.length}.`);
      stage = "reviewer";
      const rechecked = await agents.reviewClaims(revisions, segments);
      for (const decision of rechecked) {
        const claim = revisions.find((item) => item.id === decision.id);
        if (claim && decision.verdict === "supported") {
          accepted.push({ claim, evidence: decision.evidence });
          revised++;
        }
      }
      log("reviewed", `Подтвердил исправлений: ${revised}. Остальные исключены.`);
    }
  } catch (error) {
    if (error instanceof ModelProviderError && error.setupIssue) setupError = error.message;
    log("failed", "Этап не завершился. Непроверенные выводы исключены.");
    failed = true;
  }
  stage = "manager";
  log("accepted", `Сохранил подтверждённых выводов: ${accepted.length}.`);
  return {
    result: draft ? verifiedAnalysis(draft, accepted, segments, timed) : undefined,
    accepted: accepted.length, revised, omitted: claims.length - accepted.length, failed, setupError,
  };
}

// Chunk branches run independently. Within a branch a revision depends on the
// reviewer, and has exactly one opportunity to pass a second review.
export async function coordinateAnalysis(
  segments: WhisperSegment[],
  language?: string,
  timed = true,
  agents = defaultAgents,
  progress?: (completed:number,count:number)=>void,
): Promise<{ analysis: AnalysisResult; audit: AgentAudit }> {
  const chunks = partitionTranscript(segments);
  progress?.(0,chunks.length);
  const events: AgentEvent[] = [];
  const results: AnalysisResult[] = [];
  let accepted = 0, revised = 0, omitted = 0, failures = 0;
  let error: string | undefined;
  for (let index = 0; index < chunks.length; index += 2) {
    const outcomes = await Promise.all(chunks.slice(index, index + 2).map(
      (chunk, offset) => coordinateChunk(chunk, index + offset + 1, language, timed, events, agents),
    ));
    progress?.(index+outcomes.length,chunks.length);
    for (const outcome of outcomes) {
      if (outcome.result) results.push(outcome.result);
      accepted += outcome.accepted;
      revised += outcome.revised;
      omitted += outcome.omitted;
      failures += Number(outcome.failed);
      error ??= outcome.setupError;
    }
    if (error) {
      failures += Math.max(0, chunks.length - index - outcomes.length);
      break;
    }
  }
  const status = !chunks.length || (failures === chunks.length && !accepted) ? "unavailable"
    : failures || omitted ? "partial" : "verified";
  return { analysis: combineAnalysis(results, segments), audit: { status, accepted, revised, omitted, failures, events, error } };
}
