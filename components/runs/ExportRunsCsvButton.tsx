'use client';

import type { ReportFilterState } from '@lib/runs/report-view';
import { Button } from '@components/ui/button';
import { csvBlobFromResponse } from '@lib/atcs/csv-export';
import { reportFilterParams } from '@lib/runs/report-view';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

export const RUNS_EXPORT_FAILED_MESSAGE = 'Could not export the Test Runs.';
const FALLBACK_FILENAME = 'runs.csv';

export function runsCsvFilenameFrom(header: string | null): string {
  const match = header ? /filename="([^"]+)"/.exec(header) : null;
  return match?.[1] ?? FALLBACK_FILENAME;
}

export async function exportRunsCsv(projectId: string, filters: ReportFilterState): Promise<{ ok: true, filename: string } | { ok: false, message: string }> {
  try {
    const query = reportFilterParams(filters).toString();
    const response = await fetch(`/api/v1/projects/${projectId}/runs/export${query === '' ? '' : `?${query}`}`);
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: false, message: body.error?.message ?? RUNS_EXPORT_FAILED_MESSAGE };
    }
    const blob = await csvBlobFromResponse(response);
    const filename = runsCsvFilenameFrom(response.headers.get('content-disposition'));
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
    return { ok: true, filename };
  }
  catch {
    return { ok: false, message: RUNS_EXPORT_FAILED_MESSAGE };
  }
}

export function ExportRunsCsvButton({ projectId, resolveFilters }: { projectId: string, resolveFilters: () => ReportFilterState }) {
  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    if (exporting) {
      return;
    }
    setExporting(true);
    const result = await exportRunsCsv(projectId, resolveFilters());
    setExporting(false);
    if (result.ok) {
      toast.success('Test Runs exported', { description: `Saved as ${result.filename}.` });
    }
    else {
      toast.error(result.message);
    }
  };

  return (
    <Button
      type="button"
      size="sm"
      data-testid="report-export-csv"
      onMouseDown={event => event.preventDefault()}
      onClick={() => { void handleExport(); }}
      disabled={exporting}
      aria-busy={exporting}
    >
      <Download size={11} />
      {exporting ? 'Exporting…' : 'Export CSV'}
    </Button>
  );
}
