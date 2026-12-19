export type SprueOptions = {
  width: number;
  depth: number;
  neckWidth: number;
  neckHeight: number;
};

export const sprueFields = [
  {key:'width',label:'板宽',min:40,max:350,step:1,initial:220},
  {key:'depth',label:'板深',min:40,max:350,step:1,initial:220},
  {key:'neckWidth',label:'剪口宽',min:0.6,max:1.6,step:0.1,initial:0.8},
  {key:'neckHeight',label:'剪口厚',min:0.4,max:1.2,step:0.1,initial:0.6},
] as const;

export type SprueSource = {
  label: string;
  quantity: number;
} & ({repairedId: string; meshes?: never} | {repairedId?: never; meshes: Float32Array[]});

export type SprueBoard = {
  stl: ArrayBuffer;
  width: number;
  depth: number;
  height: number;
  quantity: number;
};

export type SprueRequest = {sources: SprueSource[]; options: SprueOptions};
export type SprueMessage =
  | {kind:'progress'; label:string}
  | {kind:'result'; boards:SprueBoard[]}
  | {kind:'error'; message:string};
