import type { CoalesceClient } from "../../client.js";
import { isPlainObject } from "../../utils.js";
import { listRuns, getRun, getRunResults } from "../../coalesce/api/runs.js";
import {
  resolveEnvironmentJobsByName,
  type JobRef,
} from "./resolve.js";

const RUN_SCAN_LIMIT = 50;
const DEFAULT_RUN_LIMIT_PER_JOB = 5;

export type RunSummary = {
  runID: string | null;
  runCounter: number | null;
  runStatus: string | null;
  runType: string | null;
  runStartTime: string | null;
  runEndTime: string | null;
};

export type JobMatchWithRuns = {
  job: JobRef;
  recentRuns: RunSummary[];
};

export type FindJobsByNameResult = {
  matches: JobMatchWithRuns[];
  summary: {
    jobsMatched: number;
    totalRunsReturned: number;
    runScanLimit: number;
  };
};

export type GetJobRunDetailsByNameResult = {
  job: JobRef;
  run: unknown;
  results?: unknown;
};

export async function findEnvironmentJobsByName(
  client: CoalesceClient,
  params: {
    environmentID: string;
    jobName: string;
    runLimitPerJob?: number;
  }
): Promise<FindJobsByNameResult> {
  const matches = await resolveEnvironmentJobsByName(
    client,
    params.environmentID,
    params.jobName
  );
  const runLimit = params.runLimitPerJob ?? DEFAULT_RUN_LIMIT_PER_JOB;

  if (matches.length === 0) {
    return {
      matches: [],
      summary: { jobsMatched: 0, totalRunsReturned: 0, runScanLimit: RUN_SCAN_LIMIT },
    };
  }

  const recentRuns = await fetchRecentEnvironmentRuns(client, params.environmentID);
  const out: JobMatchWithRuns[] = matches.map((job) => ({
    job,
    recentRuns: recentRuns
      .filter((r) => r.jobID === job.id)
      .slice(0, runLimit)
      .map(toRunSummary),
  }));

  return {
    matches: out,
    summary: {
      jobsMatched: out.length,
      totalRunsReturned: out.reduce((acc, m) => acc + m.recentRuns.length, 0),
      runScanLimit: RUN_SCAN_LIMIT,
    },
  };
}

export async function getEnvironmentJobRunDetailsByName(
  client: CoalesceClient,
  params: {
    environmentID: string;
    jobName: string;
    includeResults?: boolean;
  }
): Promise<GetJobRunDetailsByNameResult> {
  const matches = await resolveEnvironmentJobsByName(
    client,
    params.environmentID,
    params.jobName
  );
  if (matches.length === 0) {
    throw new Error(
      `No job in environment "${params.environmentID}" matched name "${params.jobName}". ` +
        "Use find_jobs_by_name with a shorter substring, or list_environment_jobs to see all jobs."
    );
  }
  if (matches.length > 1) {
    const names = matches.slice(0, 10).map((m) => `"${m.name}"`).join(", ");
    throw new Error(
      `Job name "${params.jobName}" matched ${matches.length} jobs in environment "${params.environmentID}": ${names}${matches.length > 10 ? ", ..." : ""}. ` +
        "Use find_jobs_by_name to inspect matches and re-run with a more specific name."
    );
  }
  const job = matches[0];

  const recentRuns = await fetchRecentEnvironmentRuns(client, params.environmentID);
  const latest = recentRuns.find((r) => r.jobID === job.id);
  if (!latest || !latest.runID) {
    throw new Error(
      `No runs found for job "${job.name}" (${job.id}) in environment "${params.environmentID}" within the last ${RUN_SCAN_LIMIT} runs. ` +
        "Use list_runs with this environmentID and jobID to page through older history."
    );
  }

  const run = await getRun(client, { runID: latest.runID });
  const includeResults = params.includeResults ?? true;
  const results = includeResults
    ? await getRunResults(client, { runID: latest.runID })
    : undefined;

  return { job, run, ...(includeResults ? { results } : {}) };
}

type RunRecord = {
  runID: string | null;
  runCounter: number | null;
  runStatus: string | null;
  runType: string | null;
  runStartTime: string | null;
  runEndTime: string | null;
  jobID: string | null;
};

async function fetchRecentEnvironmentRuns(
  client: CoalesceClient,
  environmentID: string
): Promise<RunRecord[]> {
  const response = await listRuns(client, {
    environmentID,
    limit: RUN_SCAN_LIMIT,
    orderBy: "id",
    orderByDirection: "desc",
    // detail=true is required: the Coalesce API omits runDetails (and therefore
    // runDetails.jobID, which we filter on) when this flag is absent.
    detail: true,
  });
  const data =
    isPlainObject(response) && Array.isArray(response.data) ? response.data : [];
  const records: RunRecord[] = [];
  for (const entry of data) {
    if (!isPlainObject(entry)) continue;
    const details = isPlainObject(entry.runDetails) ? entry.runDetails : null;
    records.push({
      runID:
        typeof entry.id === "string"
          ? entry.id
          : typeof entry.id === "number"
            ? String(entry.id)
            : null,
      runCounter:
        typeof entry.runCounter === "number" && Number.isFinite(entry.runCounter)
          ? entry.runCounter
          : null,
      runStatus: typeof entry.runStatus === "string" ? entry.runStatus : null,
      runType: typeof entry.runType === "string" ? entry.runType : null,
      runStartTime:
        typeof entry.runStartTime === "string" ? entry.runStartTime : null,
      runEndTime: typeof entry.runEndTime === "string" ? entry.runEndTime : null,
      jobID: extractJobID(details),
    });
  }
  return records;
}

function extractJobID(details: Record<string, unknown> | null): string | null {
  if (!details) return null;
  const raw = details.jobID;
  if (typeof raw === "string" && raw.length > 0) return raw;
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  return null;
}

function toRunSummary(r: RunRecord): RunSummary {
  return {
    runID: r.runID,
    runCounter: r.runCounter,
    runStatus: r.runStatus,
    runType: r.runType,
    runStartTime: r.runStartTime,
    runEndTime: r.runEndTime,
  };
}
