export interface RunLinkNameInput {
  testTitle: string
  outcomeLabel: string
  startedAt: string
  runLabel?: string
}

export function runHref(projectSlug: string | null | undefined, runId: string): string | null {
  if (projectSlug === null || projectSlug === undefined || projectSlug === '') { return null; }
  return `/projects/${projectSlug}/runs/${runId}`;
}

export function runLinkName({ testTitle, outcomeLabel, startedAt, runLabel }: RunLinkNameInput): string {
  const run = runLabel === undefined ? 'run' : `run ${runLabel}`;
  return `Open ${run} of ${testTitle}, ${outcomeLabel}, started ${startedAt.slice(0, 10)} ${startedAt.slice(11, 19)}`;
}
