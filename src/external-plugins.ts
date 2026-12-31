

export type ExternalPlugin = {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  sourceType: 'github' | 'local';
  sourceRef: string;
  homepage?: string;
  entry?: string;
  action?: 'tutorial'|'sprue'|'creator-model';
  prompt?: string;
  downloadUrl?: string;
  endpoint?: string;
  modelFile?: string;
  enabled: boolean;
  installedAt: number;
};

const STORAGE_KEY = 'toycreator-external-plugins-v1';
const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

export function subscribeExternalPlugins(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readExternalPlugins(): ExternalPlugin[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is ExternalPlugin =>
      !!item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string',
    );
  } catch {
    return [];
  }
}

export function writeExternalPlugins(list: ExternalPlugin[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  notify();
}

export function upsertExternalPlugin(plugin: ExternalPlugin): ExternalPlugin[] {
  const existing = readExternalPlugins();
  const next = existing.some(p => p.id === plugin.id)
    ? existing.map(p => (p.id === plugin.id ? plugin : p))
    : [plugin, ...existing];
  writeExternalPlugins(next);
  return next;
}

export function toggleExternalPlugin(id: string, enabled: boolean): ExternalPlugin[] {
  const next = readExternalPlugins().map(p => (p.id === id ? {...p, enabled} : p));
  writeExternalPlugins(next);
  return next;
}

export function removeExternalPlugin(id: string): ExternalPlugin[] {
  const next = readExternalPlugins().filter(p => p.id !== id);
  writeExternalPlugins(next);
  return next;
}

function slugId(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '') || `ext-${Date.now()}`;
}

export function normalizeManifest(
  raw: Record<string, unknown>,
  fallback: {id: string; name: string; sourceType: 'github' | 'local'; sourceRef: string; homepage?: string},
): ExternalPlugin {
  const name = typeof raw.displayName === 'string' && raw.displayName.trim()
    ? raw.displayName.trim()
    : typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim()
      : fallback.name;
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? slugId(raw.id.trim())
    : slugId(fallback.id);
  const version = typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : '0.1.0';
  const description = typeof raw.description === 'string' && raw.description.trim()
    ? raw.description.trim()
    : fallback.sourceType === 'github'
      ? `来自 GitHub 仓库 ${fallback.sourceRef}`
      : `来自本地文件 ${fallback.sourceRef}`;
  const author = typeof raw.author === 'string'
    ? raw.author.trim()
    : raw.author && typeof raw.author === 'object' && typeof (raw.author as {name?: unknown}).name === 'string'
      ? String((raw.author as {name: string}).name).trim()
      : undefined;
  const safeHttpUrl = (value: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    try {
      const url = new URL(trimmed);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
    } catch {
      return undefined;
    }
  };
  const homepage = safeHttpUrl(raw.homepage) ?? safeHttpUrl(fallback.homepage);
  const entry = typeof raw.main === 'string' ? raw.main : typeof raw.entry === 'string' ? raw.entry : undefined;

  return {
    id,
    name,
    version,
    description,
    author: author || undefined,
    sourceType: fallback.sourceType,
    sourceRef: fallback.sourceRef,
    homepage,
    entry,
    action:raw.action==='tutorial'||raw.action==='sprue'||raw.action==='creator-model'?raw.action:undefined,
    prompt:typeof raw.prompt==='string'?raw.prompt.trim().slice(0,1200):undefined,
    downloadUrl:typeof raw.downloadUrl==='string'&&raw.downloadUrl.trim()?raw.downloadUrl.trim():undefined,
    endpoint:typeof raw.endpoint==='string'&&raw.endpoint.trim()?raw.endpoint.trim():undefined,
    modelFile:typeof raw.modelFile==='string'&&raw.modelFile.trim()?raw.modelFile.trim():undefined,
    enabled:true,
    installedAt: Date.now(),
  };
}

export function parseGitHubInput(input: string): {
  owner: string;
  repo: string;
  rawManifestUrl?: string;
  homepage: string;
} | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Shorthand owner/repo
  const shortMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (shortMatch) {
    const [, owner, repo] = shortMatch;
    return {owner, repo, homepage: `https://github.com/${owner}/${repo}`};
  }

  let url: URL;
  try {
    url = new URL(trimmed.startsWith('http://') || trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  if (host === 'raw.githubusercontent.com' && parts.length >= 4) {
    const [owner, repo] = parts;
    return {owner, repo, rawManifestUrl: url.toString(), homepage: `https://github.com/${owner}/${repo}`};
  }

  if ((host === 'github.com' || host === 'www.github.com') && parts.length >= 2) {
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    if (parts[2] === 'blob' && parts.length >= 5) {
      const branch = parts[3];
      const filePath = parts.slice(4).join('/');
      return {
        owner,
        repo,
        rawManifestUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`,
        homepage: `https://github.com/${owner}/${repo}`,
      };
    }
    return {owner, repo, homepage: `https://github.com/${owner}/${repo}`};
  }

  return null;
}

