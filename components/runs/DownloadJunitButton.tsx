'use client';

import { Button } from '@components/ui/button';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

export const JUNIT_DOWNLOAD_FAILED_MESSAGE = 'Could not download the JUnit XML report. Check your connection and try again.';
const FALLBACK_FILENAME = 'run-junit.xml';

export function junitFilenameFrom(header: string | null): string {
  const match = header ? /filename="([^"]+)"/.exec(header) : null;
  return match?.[1] ?? FALLBACK_FILENAME;
}

export async function downloadJunitReport(runId: string): Promise<{ ok: true, filename: string, warning: string | null } | { ok: false, message: string }> {
  try {
    const response = await fetch(`/api/v1/runs/${runId}/junit`);
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: false, message: body.error?.message ?? JUNIT_DOWNLOAD_FAILED_MESSAGE };
    }
    const blob = await response.blob();
    const filename = junitFilenameFrom(response.headers.get('content-disposition'));
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
    return { ok: true, filename, warning: response.headers.get('x-bunkai-import-warning') };
  }
  catch {
    return { ok: false, message: JUNIT_DOWNLOAD_FAILED_MESSAGE };
  }
}

export function DownloadJunitButton({ runId }: { runId: string }) {
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    if (downloading) {
      return;
    }
    setDownloading(true);
    const result = await downloadJunitReport(runId);
    setDownloading(false);
    if (result.ok) {
      toast.success('JUnit XML report downloaded', { description: `Saved as ${result.filename}.` });
      if (result.warning) {
        toast.warning(result.warning);
      }
    }
    else {
      toast.error(result.message);
    }
  };

  return (
    <Button
      type="button"
      size="sm"
      data-testid="runner-download-junit-button"
      onClick={() => { void handleDownload(); }}
      disabled={downloading}
      aria-busy={downloading}
    >
      <Download size={11} />
      {downloading ? 'Downloading…' : 'Download JUnit XML'}
    </Button>
  );
}
