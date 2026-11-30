'use client';

import type { PaletteProject } from '@lib/command-palette/actions';
import type { ReactNode } from 'react';
import { createContext, use, useEffect, useState } from 'react';

type SetPaletteProject = (project: PaletteProject | null) => void;

const PaletteProjectContext = createContext<PaletteProject | null>(null);
const SetPaletteProjectContext = createContext<SetPaletteProject | null>(null);

// The palette is mounted in the sidebar, outside the Project layout, so the
// Project shell publishes its slug and write gate here for it to read.
export function PaletteProjectProvider({ children }: { children: ReactNode }) {
  const [project, setProject] = useState<PaletteProject | null>(null);
  return (
    <SetPaletteProjectContext value={setProject}>
      <PaletteProjectContext value={project}>{children}</PaletteProjectContext>
    </SetPaletteProjectContext>
  );
}

export function usePaletteProject(): PaletteProject | null {
  return use(PaletteProjectContext);
}

export function usePublishPaletteProject(slug: string, canCreate: boolean): void {
  const setProject = use(SetPaletteProjectContext);
  useEffect(() => {
    if (!setProject) {
      return;
    }
    setProject({ slug, canCreate });
    return () => setProject(null);
  }, [setProject, slug, canCreate]);
}
