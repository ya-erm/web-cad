import type { SelRef } from '../core/types';
import type { BuildResult } from '../kernel/protocol';
import { kernel } from '../kernel/client';

/** Measure the picked geometry where this build displays it, including parts inside sub-assemblies. */
export function measureSelection(build: BuildResult, tabId: string, refs: SelRef[]) {
  if (!build.instances) return kernel().measure({ studioKey: tabId, refs });
  const ids = new Set(refs.flatMap((ref) => 'partId' in ref ? [ref.partId] : []));
  const instances = build.instances.filter((instance) => instance.id && ids.has(instance.id));
  return kernel().measure({ studioKey: tabId, refs, instances });
}
