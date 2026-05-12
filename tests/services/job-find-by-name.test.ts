import { describe, it, expect, vi } from "vitest";
import { CoalesceApiError } from "../../src/client.js";
import {
  findEnvironmentJobsByName,
  getEnvironmentJobRunDetailsByName,
} from "../../src/services/jobs/find-by-name.js";

type Job = {
  id: string;
  name: string;
  includeSelector?: string;
  excludeSelector?: string;
};

type Run = {
  id: string;
  runCounter?: number;
  runStatus?: string;
  runType?: string;
  runStartTime?: string;
  runEndTime?: string;
  runDetails?: { jobID?: string };
};

/**
 * `listEnvironmentJobs` is implemented via `scanResourcesByID`, which probes
 * /api/v1/environments/{eid}/jobs/{numericID} sequentially and treats 404 as
 * "no resource here". We mirror that behavior in the test client.
 *
 * `listRuns` is a single GET on /api/v1/runs.
 */
function makeClient(opts: { jobs: Job[]; runs: Run[] }) {
  const get = vi.fn(async (path: string, params?: Record<string, unknown>) => {
    const jobMatch = path.match(/^\/api\/v1\/environments\/[^/]+\/jobs\/(\d+)$/);
    if (jobMatch) {
      const id = jobMatch[1];
      const hit = opts.jobs.find((j) => j.id === id);
      if (hit) {
        return {
          id: hit.id,
          name: hit.name,
          includeSelector: hit.includeSelector ?? "",
          excludeSelector: hit.excludeSelector ?? "",
        };
      }
      throw new CoalesceApiError("Not found", 404);
    }
    if (path === "/api/v1/runs") {
      // Mirror live API behavior: runDetails is only returned when detail=true.
      const stripDetails = params?.detail !== true;
      const data = stripDetails
        ? opts.runs.map(({ runDetails: _ignored, ...rest }) => rest)
        : opts.runs;
      return { data };
    }
    if (path.match(/^\/api\/v1\/runs\/[^/]+$/)) {
      const runID = path.split("/").pop()!;
      const hit = opts.runs.find((r) => r.id === runID);
      if (hit) return hit;
      throw new CoalesceApiError("Not found", 404);
    }
    if (path.match(/^\/api\/v1\/runs\/[^/]+\/results$/)) {
      return { data: [{ nodeID: "n1", status: "completed" }] };
    }
    throw new Error(`Unexpected GET ${path}`);
  });
  return { get, post: vi.fn(), put: vi.fn(), delete: vi.fn() };
}

describe("findEnvironmentJobsByName", () => {
  it("fuzzy matches case-insensitively and returns recent runs grouped by job", async () => {
    const client = makeClient({
      jobs: [
        { id: "1", name: "JOB_LOAD_DIM" },
        { id: "2", name: "JOB_LOAD_FACT" },
        { id: "3", name: "OTHER_JOB" },
      ],
      runs: [
        { id: "100", runCounter: 100, runStatus: "completed", runDetails: { jobID: "1" } },
        { id: "99", runCounter: 99, runStatus: "failed", runDetails: { jobID: "1" } },
        { id: "98", runCounter: 98, runStatus: "completed", runDetails: { jobID: "2" } },
      ],
    });

    const result = await findEnvironmentJobsByName(client as any, {
      environmentID: "env1",
      jobName: "load",
    });

    expect(result.summary.jobsMatched).toBe(2);
    expect(result.summary.totalRunsReturned).toBe(3);
    const dim = result.matches.find((m) => m.job.id === "1")!;
    expect(dim.recentRuns.map((r) => r.runID)).toEqual(["100", "99"]);
    const fact = result.matches.find((m) => m.job.id === "2")!;
    expect(fact.recentRuns.map((r) => r.runID)).toEqual(["98"]);

    const runsCall = client.get.mock.calls.find(
      (c) => c[0] === "/api/v1/runs"
    );
    expect(runsCall).toBeDefined();
    expect(runsCall![1]).toMatchObject({
      orderBy: "id",
      orderByDirection: "desc",
      detail: true,
      limit: 50,
    });
  });

  it("normalizes numeric job id from the jobs endpoint (live API shape)", async () => {
    const get = vi.fn(async (path: string, params?: Record<string, unknown>) => {
      if (path === "/api/v1/environments/env1/jobs/22") {
        // Coalesce returns numeric id on the job-detail probe.
        return { id: 22, name: "JOB_NUMERIC" };
      }
      if (path.match(/^\/api\/v1\/environments\/env1\/jobs\/\d+$/)) {
        throw new CoalesceApiError("Not found", 404);
      }
      if (path === "/api/v1/runs") {
        const data = [
          { id: "900", runStatus: "completed", runDetails: { jobID: 22 } },
        ];
        return { data: params?.detail === true ? data : data.map(({ runDetails: _ignored, ...rest }) => rest) };
      }
      throw new Error(`Unexpected GET ${path}`);
    });
    const client = { get, post: vi.fn(), put: vi.fn(), delete: vi.fn() };
    const result = await findEnvironmentJobsByName(client as any, {
      environmentID: "env1",
      jobName: "numeric",
    });
    expect(result.summary.jobsMatched).toBe(1);
    expect(result.matches[0].job.id).toBe("22");
    expect(result.matches[0].recentRuns[0].runID).toBe("900");
  });

  it("returns empty matches when no name matches", async () => {
    const client = makeClient({
      jobs: [{ id: "1", name: "JOB_X" }],
      runs: [],
    });
    const result = await findEnvironmentJobsByName(client as any, {
      environmentID: "env1",
      jobName: "nope",
    });
    expect(result.matches).toEqual([]);
    expect(result.summary.jobsMatched).toBe(0);
  });

  it("matches runs whose runDetails.jobID is a number (live API shape)", async () => {
    const client = makeClient({
      jobs: [{ id: "22", name: "Fact_Case" }],
      runs: [
        // Coalesce returns numeric jobID + numeric run id in production payloads.
        { id: 34284 as unknown as string, runDetails: { jobID: 22 as unknown as string }, runStatus: "completed" },
      ],
    });
    const result = await findEnvironmentJobsByName(client as any, {
      environmentID: "4",
      jobName: "fact_case",
    });
    expect(result.summary.totalRunsReturned).toBe(1);
    expect(result.matches[0].recentRuns[0].runID).toBe("34284");
  });

  it("respects runLimitPerJob", async () => {
    const client = makeClient({
      jobs: [{ id: "1", name: "JOB_A" }],
      runs: [
        { id: "10", runDetails: { jobID: "1" } },
        { id: "9", runDetails: { jobID: "1" } },
        { id: "8", runDetails: { jobID: "1" } },
      ],
    });
    const result = await findEnvironmentJobsByName(client as any, {
      environmentID: "env1",
      jobName: "JOB_A",
      runLimitPerJob: 2,
    });
    expect(result.matches[0].recentRuns).toHaveLength(2);
    expect(result.matches[0].recentRuns.map((r) => r.runID)).toEqual(["10", "9"]);
  });
});

describe("getEnvironmentJobRunDetailsByName", () => {
  it("returns run + results for the most recent run of the matched job", async () => {
    const client = makeClient({
      jobs: [{ id: "5", name: "JOB_DAILY" }],
      runs: [
        { id: "200", runStatus: "completed", runDetails: { jobID: "5" } },
        { id: "199", runStatus: "failed", runDetails: { jobID: "5" } },
      ],
    });

    const result = await getEnvironmentJobRunDetailsByName(client as any, {
      environmentID: "env1",
      jobName: "daily",
    });

    expect(result.job.id).toBe("5");
    expect((result.run as { id: string }).id).toBe("200");
    expect(result.results).toBeDefined();
  });

  it("omits results when includeResults=false", async () => {
    const client = makeClient({
      jobs: [{ id: "5", name: "JOB_DAILY" }],
      runs: [{ id: "200", runStatus: "completed", runDetails: { jobID: "5" } }],
    });
    const result = await getEnvironmentJobRunDetailsByName(client as any, {
      environmentID: "env1",
      jobName: "daily",
      includeResults: false,
    });
    expect(result.results).toBeUndefined();
  });

  it("errors when no jobs match", async () => {
    const client = makeClient({ jobs: [{ id: "1", name: "X" }], runs: [] });
    await expect(
      getEnvironmentJobRunDetailsByName(client as any, {
        environmentID: "env1",
        jobName: "missing",
      })
    ).rejects.toThrow(/No job .* matched name/);
  });

  it("errors when name matches multiple jobs", async () => {
    const client = makeClient({
      jobs: [
        { id: "1", name: "JOB_LOAD_A" },
        { id: "2", name: "JOB_LOAD_B" },
      ],
      runs: [],
    });
    await expect(
      getEnvironmentJobRunDetailsByName(client as any, {
        environmentID: "env1",
        jobName: "load",
      })
    ).rejects.toThrow(/matched 2 jobs/);
  });

  it("errors when matched job has no recent runs in scan window", async () => {
    const client = makeClient({
      jobs: [{ id: "1", name: "JOB_QUIET" }],
      runs: [{ id: "500", runDetails: { jobID: "999" } }],
    });
    await expect(
      getEnvironmentJobRunDetailsByName(client as any, {
        environmentID: "env1",
        jobName: "quiet",
      })
    ).rejects.toThrow(/No runs found/);
  });
});
