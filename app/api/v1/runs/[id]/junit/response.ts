import type { ExpandedRunForExport } from '@lib/runs/junit-export';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { refuseIfRunWorkspaceDeleted } from '@lib/runs/deleted-workspace';
import { mapRunRpcError } from '@lib/runs/errors';
import { junitChunks, junitImportWarning, junitReportFilename, renderJunitReport, toJunitExportRun } from '@lib/runs/junit-export';
import { chunkStream } from '@lib/runs/runs-csv-export';
import { getRunExpanded } from '@lib/supabase/rpc';
import { NextResponse } from 'next/server';

export const RUN_NOT_CLOSED_MESSAGE = 'This run is still running. Finish or abort it to download its report.';
const PROJECT_READ_FAILED_MESSAGE = 'Could not read the Project of this Run.';

export const JUNIT_IMPORT_WARNING_HEADER = 'X-Bunkai-Import-Warning';

export interface JunitDownload {
  xml: string
  filename: string
  importWarning?: string | null
}

export function isUuid(value: string): boolean {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}

export function extractJunitRunId(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean);
  return segments.at(-2) ?? '';
}

export async function buildJunitDownload(
  admin: SupabaseClient<Database>,
  params: { actorUserId: string, runId: string },
): Promise<JunitDownload> {
  const { data, error } = await getRunExpanded(admin, params);
  if (error) {
    await refuseIfRunWorkspaceDeleted(admin, { error, runId: params.runId, userId: params.actorUserId });
    mapRunRpcError(error);
  }
  const run = data as unknown as ExpandedRunForExport & { project_id: string };
  if (run.status === 'running') {
    throw new ApiError('conflict', RUN_NOT_CLOSED_MESSAGE, { details: { reason: 'run_not_closed' } });
  }

  const { data: project, error: projectError } = await admin
    .from('projects')
    .select('slug')
    .eq('id', run.project_id)
    .maybeSingle();
  if (projectError || !project) {
    throw new ApiError('internal_error', PROJECT_READ_FAILED_MESSAGE);
  }

  const report = renderJunitReport(toJunitExportRun(run));
  return {
    xml: report.xml,
    filename: junitReportFilename(project.slug, run.id),
    importWarning: junitImportWarning(report.tests, Buffer.byteLength(report.xml)),
  };
}

export function junitResponse(download: JunitDownload): NextResponse {
  return new NextResponse(chunkStream(junitChunks(download.xml)), {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="${download.filename}"`,
      'Cache-Control': 'private, no-store',
      ...(download.importWarning ? { [JUNIT_IMPORT_WARNING_HEADER]: download.importWarning } : {}),
    },
  });
}
