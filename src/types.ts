import type { ParametricPodSpec } from './parametric-pods/types';

export type Part = {
  id: string;
  /** Proprietary ToyCreator SKU / part number shown in UI & BOM (keeps `id` stable for backward compatibility). */
  code?: string;
  name: string;
  subtitle: string;
  category: string;
  color: string;
  description: string;
  author: string;
  license: string;
  source: string;
  model: string;
  sourceType: 'ldraw' | 'self' | 'appearance' | 'custom';
  library?: string;
  mirrorX?: boolean;
  referenceModel?: boolean;
  placementReference?: string;
  dependencies?: number;
  data?: string;
  format?: string;
  origin?: 'official' | 'model-pose';
  aliases?: string[];
  usedIn?: string[];
  modelReferences?: string[];
  sourceModel?: string;
  component?: boolean;
  preserveMaterials?: boolean;
  /** Parametric hardware pod spec (format === 'parametric'); synthesized deterministically as a watertight solid. */
  parametric?: ParametricPodSpec;
};

export function partCode(part?: Part | null): string {
  if (!part) return '';
  return part.code || part.id;
}

export function isLDrawPart(part?: Part | null): boolean {
  if (!part) return true;
  if (part.sourceType === 'ldraw') return true;
  return ['dat', 'ldr', 'mpd'].includes(part.format ?? '');
}

export function isMeshTintable(part?: Part | null): boolean {
  if (!part || part.preserveMaterials) return false;
  return !isLDrawPart(part);
}

export type TreeItem = { id: string; name: string; visible: boolean; count: number };
export type ViewName = 'perspective' | 'front' | 'right' | 'top' | 'bottom';
export type SavedProject = {
  format: 'toycreator-project';
  version: 1;
  name: string;
  partId: string | null;
  mode: string;
  grid: boolean;
  gridSize: number;
  color: string;
  customParts: Part[];
  position: number[];
  rotation: number[];
};
