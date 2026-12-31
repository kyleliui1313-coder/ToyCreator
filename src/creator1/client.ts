import type {Part} from '../types';
import type {Creator1Output, Creator1Request} from './solver';

export type Creator1Progress = {
  stage: string;
  pct: number;
  partCount: number;
};

type WorkerOut =
  | {type: 'progress'; id: number; stage: string; pct: number; partCount: number}
  | {type: 'done'; id: number; result: Creator1Output}
  | {type: 'error'; id: number; error: string};

let worker: Worker | null = null;
let serial = 0;

function ensureWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./creator1.worker.ts', import.meta.url), {type: 'module'});
  }
  return worker;
}

export function runOfflineCreator1(
  req: Creator1Request,
  catalog: Part[],
  options?: {
    onProgress?: (p: Creator1Progress) => void;
    signal?: AbortSignal;
  },
): Promise<Creator1Output> {
  const w = ensureWorker();
  const id = ++serial;
  const baseUrl = new URL('/creator1/', window.location.href).href;

  return new Promise<Creator1Output>((resolve, reject) => {
    const cleanup = () => {
      w.removeEventListener('message', onMsg);
      w.removeEventListener('error', onErr);
      w.removeEventListener('messageerror', onMsgErr);
      options?.signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      w.postMessage({type: 'abort', id});
      cleanup();
      reject(Error('已取消生成'));
    };
    const onErr = (ev: ErrorEvent) => {
      cleanup();
      worker?.terminate();
      worker = null;
      reject(Error(ev.message || '离线推理引擎异常'));
    };
    const onMsgErr = () => {
      cleanup();
      worker?.terminate();
      worker = null;
      reject(Error('离线推理结果解析失败'));
    };
    const onMsg = (ev: MessageEvent<WorkerOut>) => {
      const data = ev.data;
      if (data.id !== id) return;
      if (data.type === 'progress') {
        options?.onProgress?.({stage: data.stage, pct: data.pct, partCount: data.partCount});
      } else if (data.type === 'done') {
        cleanup();
        resolve(data.result);
      } else if (data.type === 'error') {
        cleanup();
        reject(Error(data.error));
      }
    };

    if (options?.signal?.aborted) {
      reject(Error('已取消生成'));
      return;
    }
    options?.signal?.addEventListener('abort', onAbort, {once: true});
    w.addEventListener('message', onMsg);
    w.addEventListener('error', onErr);
    w.addEventListener('messageerror', onMsgErr);
    try {
      w.postMessage({type: 'generate', id, baseUrl, req, catalog});
    } catch (err) {
      cleanup();
      reject(err instanceof Error ? err : Error('无法启动离线推理任务'));
    }
  });
}
