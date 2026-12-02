import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';

const IdParam = {
  name: 'id',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const, format: 'uuid' as const },
  description: 'The Project whose Runs to export.',
};

const DateFromParam = {
  name: 'date_from',
  in: 'query' as const,
  required: false,
  schema: { type: 'string' as const, format: 'date' as const },
  description: 'Inclusive lower bound on the Run start, matched as a UTC calendar day (YYYY-MM-DD). Same rule as the report.',
};

const DateToParam = {
  name: 'date_to',
  in: 'query' as const,
  required: false,
  schema: { type: 'string' as const, format: 'date' as const },
  description: 'Inclusive upper bound on the Run start, matched as a UTC calendar day (YYYY-MM-DD). Rejected (422) when earlier than date_from.',
};

const ModuleIdParam = {
  name: 'module_id',
  in: 'query' as const,
  required: false,
  schema: { type: 'string' as const, format: 'uuid' as const },
  description: 'Only Runs whose module is exactly this one; Runs of its child modules are not included.',
};

const StatusParam = {
  name: 'status',
  in: 'query' as const,
  required: false,
  schema: { type: 'array' as const, items: { type: 'string' as const, enum: ['passed', 'failed', 'aborted'] } },
  style: 'form' as const,
  explode: true,
  description: 'Repeatable. `running` is not a filter value (422); a running Run still appears when the other filters match.',
};

const ExecutorParam = {
  name: 'executor',
  in: 'query' as const,
  required: false,
  schema: { type: 'array' as const, items: { type: 'string' as const, enum: ['human', 'agent', 'ci'] } },
  style: 'form' as const,
  explode: true,
  description: 'Repeatable. Manual is `human`; Automated is `agent` and `ci`.',
};

const BranchParam = {
  name: 'branch',
  in: 'query' as const,
  required: false,
  schema: { type: 'string' as const, minLength: 1, maxLength: 255 },
  description: 'Only Runs reported with exactly this branch, case-sensitive.',
};

registry.registerPath({
  method: 'get',
  path: '/api/v1/projects/{id}/runs/export',
  tags: ['Runs'],
  summary: 'Export a Project\'s filtered Runs as one CSV file',
  description: 'Bearer `atc:read` (or cookie session). Anyone who can read the Project Run report can export it, viewers and read-only Projects included. Takes the report filters (`GET /api/v1/projects/{id}/runs/report`) with the same meaning, and answers every matching Run of this Project, Running and Aborted included, newest first (start time, then Run id, both descending), read at one instant. Not paged: `limit` or `cursor` is refused (422, reason `export_not_paged`). The whole file or nothing: above 5,000 matching Runs the answer is 422 `export_too_large`, and a file over 4,500,000 bytes is 413 `file_too_large`. The CSV is UTF-8 with a byte-order mark, CRLF record delimiters and RFC 4180 quoting; header `Run ID,Test,Branch,Module,Environment,Executor,Mode,Outcome,Ran (UTC),Finished (UTC)`; Executor is Human, Agent or CI; Mode is Manual or Automated; Outcome is Passed, Failed, Aborted or Running; times are `YYYY-MM-DD HH:mm:ss` in UTC; a missing branch, module, environment or finish is an empty cell. A text cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return is written with a leading `\'` so a spreadsheet reads it as text. File name `<project-slug>-runs-YYYYMMDD-HHMMSS.csv` in UTC. Responses are `Cache-Control: private, no-store`.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [IdParam, DateFromParam, DateToParam, ModuleIdParam, StatusParam, ExecutorParam, BranchParam],
  responses: {
    200: {
      description: 'The CSV file, `Content-Disposition: attachment`. A header-only file when nothing matches.',
      content: { 'text/csv': { schema: z.string() } },
    },
    400: { description: 'Malformed Project id (not a UUID).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated, or a revoked or expired token.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:read scope.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'Project not found (missing, not visible, or another workspace, non-disclosing).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    413: { description: 'The file would be over 4,500,000 bytes, the hosted response limit (`file_too_large`, reason `export_file_too_large`). No partial file is sent.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    422: { description: 'A filter failed validation (`validation_failed`), `limit` or `cursor` was sent (`validation_failed`, reason `export_not_paged`), or more than 5,000 Runs match (`export_too_large`, message "More than 5,000 runs match. Narrow the filters and export again.").', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});
