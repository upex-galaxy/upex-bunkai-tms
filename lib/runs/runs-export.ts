import type { ReportQuery } from '@lib/runs/report-validation';
import type { RunExportRow } from '@lib/runs/runs-csv-export';
import type { Database } from '@lib/types/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@lib/api/error-envelope';
import { parseReportParams } from '@lib/runs/report-validation';
import {
  chunkStream,
  renderRunsCsvChunks,
  RUNS_EXPORT_MAX_ROWS,
  RUNS_EXPORT_TOO_MANY_MESSAGE,
  runsExportFilename,
} from '@lib/runs/runs-csv-export';
import { exportProjectRuns } from '@lib/supabase/rpc';
import { NextResponse } from 'next/server';

export const RUNS_EXPORT_NOT_PAGED_MESSAGE = 'The export is not paged. Remove limit and cursor.';
export const RUNS_EXPORT_READ_FAILED_MESSAGE = 'Could not read the Test Runs of this Project.';

export type RunExportQuery = Omit<ReportQuery, 'limit' | 'cursor'>;

export interface RunsExportDownload {
  chunks: Uint8Array[]
  filename: string
}

interface RunExportPayload {
  project_slug: string
  over_limit: boolean
  items: RunExportRow[] | null
}

export function parseRunExportParams(params: URLSearchParams): RunExportQuery {
  if (params.has('limit') || params.has('cursor')) {
    throw new ApiError('validation_failed', RUNS_EXPORT_NOT_PAGED_MESSAGE, { details: { reason: 'export_not_paged' } });
  }
  const { limit: _limit, cursor: _cursor, ...filters } = parseReportParams(params);
  return filters;
}

export async function buildRunsExport(
  db: SupabaseClient<Database>,
  params: { projectId: string, query: RunExportQuery, now: Date },
): Promise<RunsExportDownload> {
  const { query } = params;
  const { data, error } = await exportProjectRuns(db, {
    projectId: params.projectId,
    dateFrom: query.date_from ?? null,
    dateTo: query.date_to ?? null,
    moduleId: query.module_id ?? null,
    status: query.status ?? null,
    executorMode: query.executor ?? null,
    branch: query.branch ?? null,
    maxRows: RUNS_EXPORT_MAX_ROWS,
  });
  if (error) {
    if (error.code === 'P0002') {
      throw new ApiError('not_found', 'Project not found.', { details: { reason: 'not_found' } });
    }
    throw new ApiError('internal_error', RUNS_EXPORT_READ_FAILED_MESSAGE);
  }

  const payload = data as unknown as RunExportPayload;
  if (payload.over_limit || payload.items === null) {
    throw new ApiError('export_too_large', RUNS_EXPORT_TOO_MANY_MESSAGE, {
      details: { reason: 'export_too_large', limit_rows: RUNS_EXPORT_MAX_ROWS },
    });
  }

  return { chunks: renderRunsCsvChunks(payload.items), filename: runsExportFilename(payload.project_slug, params.now) };
}

export function runsExportResponse(download: RunsExportDownload): NextResponse {
  return new NextResponse(chunkStream(download.chunks), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${download.filename}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
