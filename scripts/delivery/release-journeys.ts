import { execFile } from "node:child_process";
import { rmSync } from "node:fs";

type RunOptions = { env?: Record<string, string>; input?: string };
type RunResult = { code: number; stdout: string; stderr: string };
type Run = (command: string, args: string[], options?: RunOptions) => Promise<RunResult>;
type Step = { title: string; error?: unknown };
type Suite = {
  specs?: Array<{ title: string; tests: Array<{ results: Array<{ status: string; steps?: Step[] }> }> }>;
  suites?: Suite[];
};

const command = ["node_modules/@playwright/test/cli.js", "test", "--config=tests/e2e/release/playwright.config.ts"];
const accounts = ["owner", "staff"];

export const runCommand: Run = (program, args, { env = {}, input } = {}) =>
  new Promise((done) => {
    const child = execFile(program, args, {
      encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_UPDATE_NOTIFIER: "1", ...env },
    }, (error, stdout, stderr) => done({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr }));
    child.stdin?.end(input);
  });

function readResults(stdout: string) {
  const results = new Map<string, { passed: boolean; step?: string }>();
  const visit = (suite: Suite) => {
    for (const { title, tests } of suite.specs ?? []) {
      const last = tests[0]?.results.at(-1);
      results.set(title, { passed: last?.status === "passed", step: last?.steps?.find(({ error }) => error)?.title });
    }
    suite.suites?.forEach(visit);
  };
  visit(JSON.parse(stdout) as Suite);
  return results;
}

export async function runJourneys({ webUrl, bypass, output, env = {}, run = runCommand }: {
  webUrl: string; bypass?: string; output: string; env?: Record<string, string>; run?: Run;
}) {
  const { code, stdout } = await run(process.execPath, command, {
    env: { ...env, RELEASE_WEB_URL: webUrl, RELEASE_WEB_BYPASS: bypass ?? "", RELEASE_OUTPUT_DIR: output },
  });
  rmSync(output, { recursive: true, force: true });
  let results: ReturnType<typeof readResults>;
  try {
    results = readResults(stdout);
  } catch {
    throw new Error("The browser tests did not start.");
  }
  for (const account of accounts) {
    const result = results.get(account);
    if (!result?.passed) throw new Error(`The browser test as ${account} failed at: ${result?.step ?? "start"}.`);
  }
  if (code !== 0) throw new Error("The browser tests ended with an error.");
  return { passed: true, accounts };
}
