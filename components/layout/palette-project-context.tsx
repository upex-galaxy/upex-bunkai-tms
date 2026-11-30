'use client';

import type { PaletteProject } from '@lib/command-palette/actions';
import type { ReactNode } from 'react';
import { createContext, use, useEffect, useMemo, useState } from 'react';

interface PaletteProjectContextValue {
  project: PaletteProject | null
  setProject: (project: PaletteProject | null) => void
}

const PaletteProjectContext = createContext<PaletteProjectContextValue | null>(null);

// The palette is mounted in the sidebar, outside the Project layout, so the
// Project shell publishes its slug and write gate here for it to read.
export function PaletteProjectProvider({ children }: { children: ReactNode }) {
  const [project, setProject] = useState<PaletteProject | null>(null);
  const value = useMemo(() => ({ project, setProject }), [project]);
  return <PaletteProjectContext value={value}>{children}</PaletteProjectContext>;
}

export function usePaletteProject(): PaletteProject | null {
  return use(PaletteProjectContext)?.project ?? null;
}

export function usePublishPaletteProject(slug: string, canCreate: boolean): void {
  const setProject = use(PaletteProjectContext)?.setProject;
  useEffect(() => {
    if (!setProject) {
      return;
    }
    setProject({ slug, canCreate });
    return () => setProject(null);
  }, [setProject, slug, canCreate]);
}
