import Manifold, { type ManifoldToplevel } from 'manifold-3d';

let instance: Promise<ManifoldToplevel> | null = null;

export function getManifoldApi(): Promise<ManifoldToplevel> {
  if (!instance) {
    instance = (async () => {
      if (typeof window !== 'undefined' || typeof self !== 'undefined') {
        const { default: wasmUrl } = await import('manifold-3d/manifold.wasm?url');
        const api = await Manifold({ locateFile: () => wasmUrl });
        api.setup();
        return api;
      }
      const api = await Manifold();
      api.setup();
      return api;
    })().catch(error => {
      instance = null;
      throw error;
    });
  }
  return instance;
}
