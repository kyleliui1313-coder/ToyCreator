import type {AssemblyDocument} from '../assembly';
import type {TutorialVideoSettings} from './config';

export type CachedTutorialVideo = {
  key: string;
  projectId: string;
  projectName: string;
  blob: Blob;
  ext: string;
  url: string;
  duration: number;
  createdAt: number;
  sizeBytes: number;
};

const MAX_ENTRIES = 12;
const cache = new Map<string, CachedTutorialVideo>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Deterministic key covering both project geometry/structure and all video render settings.
 * Editing the project or changing any render option automatically produces a new key.
 */
export function tutorialVideoCacheKey(doc: AssemblyDocument, settings: TutorialVideoSettings): string {
  const docPayload = JSON.stringify({
    id: doc.id,
    name: doc.name,
    instances: doc.instances.map(i => [
      i.id, i.partId, i.position, i.rotation, i.color, i.visible, i.bodyScale ?? null,
    ]),
    connections: doc.connections.map(c => [
      c.a.instanceId, c.a.portId, c.b.instanceId, c.b.portId, c.slide ?? null,
    ]),
    customParts: doc.customParts.map(p => [p.id, p.format ?? '', p.data?.length ?? 0, p.model]),
  });
  const configPayload = JSON.stringify([
    settings.aspect,
    settings.resolution,
    settings.motion,settings.pace,
    settings.theme,
    settings.showCaptions,
    settings.highlight,settings.showGuideArrow,
    settings.showIntroOutro,
    settings.soundEffects,
  ]);
  return `${doc.id}:${fnv1a(docPayload)}:${fnv1a(configPayload)}`;
}

export function getCachedTutorialVideo(key: string): CachedTutorialVideo | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  // Touch LRU order
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

export function setCachedTutorialVideo(
  key: string,
  meta: {projectId: string; projectName: string; blob: Blob; ext: string; duration: number},
): CachedTutorialVideo {
  const existing = cache.get(key);
  if (existing) {
    URL.revokeObjectURL(existing.url);
    cache.delete(key);
  }
  while (cache.size >= MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    const oldest = cache.get(oldestKey);
    if (oldest) URL.revokeObjectURL(oldest.url);
    cache.delete(oldestKey);
  }
  const entry: CachedTutorialVideo = {
    key,
    projectId: meta.projectId,
    projectName: meta.projectName,
    blob: meta.blob,
    ext: meta.ext,
    url: URL.createObjectURL(meta.blob),
    duration: meta.duration,
    createdAt: Date.now(),
    sizeBytes: meta.blob.size,
  };
  cache.set(key, entry);
  notify();
  return entry;
}

export function deleteCachedTutorialVideo(key: string): void {
  const entry = cache.get(key);
  if (!entry) return;
  URL.revokeObjectURL(entry.url);
  cache.delete(key);
  notify();
}

export function clearTutorialVideoCache(): void {
  if (!cache.size) return;
  for (const entry of cache.values()) URL.revokeObjectURL(entry.url);
  cache.clear();
  notify();
}

export function tutorialVideoCacheStats(): {count: number; totalBytes: number} {
  let totalBytes = 0;
  for (const entry of cache.values()) totalBytes += entry.sizeBytes;
  return {count: cache.size, totalBytes};
}

export function subscribeTutorialVideoCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Automatically release all session object URLs when the window/app closes.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', clearTutorialVideoCache);
  window.addEventListener('pagehide', clearTutorialVideoCache);
}
