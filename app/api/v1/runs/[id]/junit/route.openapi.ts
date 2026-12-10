import { ErrorEnvelopeSchema, registry, z } from '@lib/openapi/registry';

const IdParam = {
  name: 'id',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const, format: 'uuid' as const },
  description: 'The closed Run to download.',
};

registry.registerPath({
  method: 'get',
  path: '/api/v1/runs/{id}/junit',
  tags: ['Runs'],
  summary: 'Download a closed Run as a JUnit XML report',
  description: 'Bearer `atc:read` (or cookie session). Any member who can read the Run, viewers included, read-only Projects included. Answers the whole file or nothing: every refusal is sent before any XML byte, and the file itself is streamed, so its size is not capped by the hosted response limit. The file is `<testsuites>` holding one `<testsuite>` whose `name` is the Test title recorded on the Run, with `tests`, `failures`, `skipped`, `errors="0"`, `timestamp` (start, UTC) and `time` (seconds from start to finish). One `<testcase>` per chain position in order, `name` = ATC title, `classname` = Test title, decided by its steps: any failed step gives `<failure message>` listing each failed step as "Step n failed" plus ": note" when it has one (2000 characters at most); otherwise any blocked step gives `<skipped message="Blocked">`; otherwise every step passed gives a plain testcase; anything else gives `<skipped message="Not run">`. Run details are `bunkai.*` suite properties (`run_id`, `status`, `executor_mode`, `environment`, `abort_reason`, `branch`, `commit`, `pipeline_name`, `pipeline_url`), written only when the Run has them, and report entries of a CI Run that matched no step are `bunkai.unmatched.<n>.name|classname|result` properties. Names are cut at 255 characters; characters XML 1.0 forbids are removed. No person\'s name or identifier and no evidence is written. The file is accepted back by `POST /api/v1/runs/uploads` when it fits the upload caps: 10 MB uncompressed and 1,000 testcases. A Run whose file exceeds either cap still downloads in full, and the response carries the `X-Bunkai-Import-Warning` header with the reason; the upload then refuses it with 422 (`report_too_many_entries`) or 413 (`file_too_large`). File name `<project-slug>-run-<first 8 characters of the Run id>-junit.xml`, using the Project slug at download time. Responses are `Cache-Control: private, no-store`.',
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  parameters: [IdParam],
  responses: {
    200: {
      description: 'The JUnit XML report, `Content-Disposition: attachment`.',
      content: { 'application/xml': { schema: z.string() } },
    },
    400: { description: 'Malformed id (not a UUID).', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    401: { description: 'Not authenticated, or a revoked or expired token.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    403: { description: 'Missing atc:read scope.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    404: { description: 'Run not found (missing, not visible, or foreign workspace, non-disclosing). A member of a workspace the Owner has deleted gets `not_found` with reason `workspace_deleted` instead.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
    409: { description: 'The Run is still running (`conflict`, reason `run_not_closed`): finish or abort it first.', content: { 'application/json': { schema: ErrorEnvelopeSchema } } },
  },
});
