import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import type {Part} from '../types';
import {inspectLocally} from '../validation-core';
import {
  generateCreator1Car,
  type Creator1Meta,
  type Creator1Request,
} from './solver';

type StartMsg = {
  type: 'generate';
  id: number;
  baseUrl: string;
  req: Creator1Request;
  catalog: Part[];
};

type AbortMsg = {
  type: 'abort';
  id: number;
};

type WorkerIn = StartMsg | AbortMsg;

let cachedBase = '';
let cachedMeta: Creator1Meta | null = null;
let plannerSession: ort.InferenceSession | null = null;
let rankerSession: ort.InferenceSession | null = null;
let abortedId = -1;

async function ensureReady(baseUrl: string, onProgress: (stage: string, pct: number, partCount: number) => void) {
  if (cachedMeta && plannerSession && rankerSession && cachedBase === baseUrl) return;
  onProgress('正在加载本地 Creator 1.1 神经网络 (9.32M)…', 2, 0);

  ort.env.wasm.wasmPaths = {wasm: new URL(wasmUrl, self.location.href).href};
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;

  const [metaRes, plannerBuf, rankerBuf] = await Promise.all([
    fetch(new URL('creator1_meta.json', baseUrl).href).then(r => {
      if (!r.ok) throw Error('无法读取 creator1_meta.json');
      return r.json() as Promise<Creator1Meta>;
    }),
    fetch(new URL('planner.onnx', baseUrl).href).then(r => {
      if (!r.ok) throw Error('无法读取 planner.onnx');
      return r.arrayBuffer();
    }),
    fetch(new URL('ranker.onnx', baseUrl).href).then(r => {
      if (!r.ok) throw Error('无法读取 ranker.onnx');
      return r.arrayBuffer();
    }),
  ]);

  const sessOpts: ort.InferenceSession.SessionOptions = {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  };
  plannerSession = await ort.InferenceSession.create(new Uint8Array(plannerBuf), sessOpts);
  rankerSession = await ort.InferenceSession.create(new Uint8Array(rankerBuf), sessOpts);
  cachedMeta = metaRes;
  cachedBase = baseUrl;
}

self.onmessage = async (event: MessageEvent<WorkerIn>) => {
  const msg = event.data;
  if (msg.type === 'abort') {
    abortedId = msg.id;
    return;
  }

  const {id, baseUrl, req, catalog} = msg;
  const emitProgress = (stage: string, pct: number, partCount: number) => {
    self.postMessage({type: 'progress', id, stage, pct, partCount});
  };

  try {
    await ensureReady(baseUrl, emitProgress);
    if (abortedId === id) throw Error('已取消生成');

    const result = await generateCreator1Car(req, cachedMeta!, {
      runPlanner: async (specVec, styleZ) => {
        const out = await plannerSession!.run({
          spec_vec: new ort.Tensor('float32', specVec, [1, 12]),
          style_z: new ort.Tensor('float32', styleZ, [1, cachedMeta!.styleDim ?? 12]),
        });
        return {
          topH: new Float32Array(out.top_h.data as Float32Array),
          sideW: new Float32Array(out.side_w.data as Float32Array),
        };
      },
      runRanker: async ({specVec, curPhase, mvCtx, histToks, histPadF, candToks, candGeom, numCands}) => {
        const out = await rankerSession!.run({
          spec_vec: new ort.Tensor('float32', specVec, [1, 12]),
          cur_phase: new ort.Tensor('int64', BigInt64Array.from([BigInt(curPhase)]), [1]),
          mv_ctx: new ort.Tensor('float32', mvCtx, [1, 6, 48, 24]),
          hist_toks: new ort.Tensor('int64', histToks, [1, cachedMeta!.maxHistLen, 7]),
          hist_pad_f: new ort.Tensor('float32', histPadF, [1, cachedMeta!.maxHistLen]),
          cand_toks: new ort.Tensor('int64', candToks, [1, numCands, 7]),
          cand_geom: new ort.Tensor('float32', candGeom, [1, numCands, 12]),
        });
        return new Float32Array(out.scores.data as Float32Array);
      },
      checkIncremental: async (doc, changedIds) => {
        const issues = await inspectLocally(doc, catalog, new Set(changedIds));
        return issues.length === 0;
      },
      checkFull: async (doc) => {
        const issues = await inspectLocally(doc, catalog);
        return issues.length === 0;
      },
      onProgress: emitProgress,
      isAborted: () => abortedId === id,
    });

    self.postMessage({type: 'done', id, result});
  } catch (err) {
    self.postMessage({
      type: 'error',
      id,
      error: err instanceof Error ? err.message : '离线生成失败',
    });
  }
};
