import type { ConnectionPort } from '../connection-catalog';

export type ParametricPodKind = 'engine-servo' | 'chassis-electronics' | 'servo-horn';

export type WireSlotSide = 'rear' | 'front' | 'both' | 'none';
export type MountStyle = 'side-y' | 'side-z' | 'both';
export type PodShellStyle = 'open-bay' | 'engine-hood' | 'fuel-tank' | 'servo-cowling' | 'rear-drive';

export type LockedMountSpec = {
  /** Fixed 8 mm grid Z half-span (mm), e.g. 16, 24, 32 */
  railHalfZ: number;
  /** Fixed 8 mm grid X hole coordinates (mm) */
  holeXs: number[];
  /** Fixed mounting ear orientation */
  mountStyle?: MountStyle;
};

export const POD_SHELL_STYLES: { id: PodShellStyle; label: string }[] = [
  { id: 'open-bay', label: '标准敞口舱' },
  { id: 'engine-hood', label: '发动机罩外观' },
  { id: 'fuel-tank', label: '油箱/电池外观' },
  { id: 'servo-cowling', label: '转向机罩外观' },
  { id: 'rear-drive', label: '动力驱动舱外观' },
];

export type ParametricPodSpec = {
  kind: ParametricPodKind;
  presetId?: string;
  /** Inner component length along X (mm) */
  cavityLength: number;
  /** Inner component height along Y (mm) */
  cavityHeight: number;
  /** Inner component width along Z (mm) */
  cavityWidth: number;
  /** Printable structural wall thickness (mm) */
  wallThickness: number;
  /** Assembly clearance added per side to inner cavity (mm) */
  clearance: number;
  /** Cable / USB / actuator wire slot side */
  wireSlot: WireSlotSide;
  /** Engine-servo: offset from servo body center to output shaft along +X (mm); output shaft always locks at X=0 */
  shaftOffsetX?: number;
  /** Mounting ear bore orientation on 8 mm grid */
  mountStyle?: MountStyle;
  /** Exterior appearance shell styling outside the electronics cavity */
  shellStyle?: PodShellStyle;
  /** Closed appearance top cover (hides inner electronics in assembly scene, opens in pod editor preview) */
  enclosureLid?: boolean;
  /** Locked 8 mm mounting interface kept strictly unchanged while cavity & exterior shell resize */
  lockMount?: LockedMountSpec;
  /** Servo-horn: servo spline bore diameter (mm) */
  splineDiameter?: number;
  /** Servo-horn: number of 8 mm pitch Technic lever arms (0, 1, 2) */
  hornArms?: 0 | 1 | 2;
  /** Servo-horn: number of 8 mm pin-holes per arm (1..3) */
  hornArmHoles?: 1 | 2 | 3;
};

export type ParametricPreset = {
  id: string;
  kind: ParametricPodKind;
  label: string;
  badge: string;
  description: string;
  defaultColor: string;
  spec: ParametricPodSpec;
};

export const PARAMETRIC_PRESETS: ParametricPreset[] = [
  {
    id: 'sg90',
    kind: 'engine-servo',
    label: 'SG90 9g 微型舵机',
    badge: '22.5×22.5×12.2 mm',
    description: '最常见入门教学 9g 舵机，输出轴自动对齐 X=0 中心网格，两侧挂耳落在 Z=±16 mm。',
    defaultColor: '#373e47',
    spec: {
      kind: 'engine-servo',
      presetId: 'sg90',
      cavityLength: 22.5,
      cavityHeight: 22.5,
      cavityWidth: 12.2,
      wallThickness: 2.2,
      clearance: 0.35,
      wireSlot: 'rear',
      shaftOffsetX: 5.5,
      mountStyle: 'side-z',
    },
  },
  {
    id: 'mg90s',
    kind: 'engine-servo',
    label: 'MG90S 金属齿舵机',
    badge: '22.8×28.5×12.6 mm',
    description: '金属齿轮增强版微型舵机，适合前轮转向拉杆驱动，接口兼容标准 8 mm 车架。',
    defaultColor: '#373e47',
    spec: {
      kind: 'engine-servo',
      presetId: 'mg90s',
      cavityLength: 22.8,
      cavityHeight: 28.5,
      cavityWidth: 12.6,
      wallThickness: 2.2,
      clearance: 0.35,
      wireSlot: 'rear',
      shaftOffsetX: 5.5,
      mountStyle: 'side-z',
    },
  },
  {
    id: 'mg996r',
    kind: 'engine-servo',
    label: 'MG996R 标准大扭力舵机',
    badge: '40.7×42.9×19.8 mm',
    description: '标准大扭力金属舵机，适合大型底盘或高负载转向/机械臂关节。',
    defaultColor: '#2d333b',
    spec: {
      kind: 'engine-servo',
      presetId: 'mg996r',
      cavityLength: 40.7,
      cavityHeight: 42.9,
      cavityWidth: 19.8,
      wallThickness: 2.4,
      clearance: 0.4,
      wireSlot: 'rear',
      shaftOffsetX: 10.0,
      mountStyle: 'side-z',
    },
  },
  {
    id: 'tt-motor',
    kind: 'engine-servo',
    label: 'TT 直流减速电机',
    badge: '65.0×22.5×18.8 mm',
    description: '常见黄色双轴/单轴 TT 减速马达外壳仓，带散热肋条与尾部出线口。',
    defaultColor: '#d97706',
    spec: {
      kind: 'engine-servo',
      presetId: 'tt-motor',
      cavityLength: 65.0,
      cavityHeight: 22.5,
      cavityWidth: 18.8,
      wallThickness: 2.2,
      clearance: 0.4,
      wireSlot: 'rear',
      shaftOffsetX: 21.0,
      mountStyle: 'side-z',
    },
  },
  {
    id: 'esp32',
    kind: 'chassis-electronics',
    label: 'ESP32-DevKitC 开发板',
    badge: '55.0×14.0×28.0 mm',
    description: 'Wi-Fi / 蓝牙物联网主控仓，前留 USB 烧录与供电开口，两侧带 8 mm 车架挂耳。',
    defaultColor: '#253142',
    spec: {
      kind: 'chassis-electronics',
      presetId: 'esp32',
      cavityLength: 55.0,
      cavityHeight: 14.0,
      cavityWidth: 28.0,
      wallThickness: 2.2,
      clearance: 0.4,
      wireSlot: 'both',
      mountStyle: 'side-z',
    },
  },
  {
    id: 'arduino-nano',
    kind: 'chassis-electronics',
    label: 'Arduino Nano 主板',
    badge: '45.0×12.0×18.0 mm',
    description: '紧凑型 Arduino Nano 底盘舱，适合轻量化教育遥控小车。',
    defaultColor: '#1f4e5f',
    spec: {
      kind: 'chassis-electronics',
      presetId: 'arduino-nano',
      cavityLength: 45.0,
      cavityHeight: 12.0,
      cavityWidth: 18.0,
      wallThickness: 2.0,
      clearance: 0.4,
      wireSlot: 'both',
      mountStyle: 'side-z',
    },
  },
  {
    id: 'microbit',
    kind: 'chassis-electronics',
    label: 'micro:bit V2 主板',
    badge: '52.0×12.0×43.0 mm',
    description: '面向 K12 编程教学的 micro:bit 平放底座仓，露出正面 LED 点阵与按键。',
    defaultColor: '#30363d',
    spec: {
      kind: 'chassis-electronics',
      presetId: 'microbit',
      cavityLength: 52.0,
      cavityHeight: 12.0,
      cavityWidth: 43.0,
      wallThickness: 2.2,
      clearance: 0.4,
      wireSlot: 'both',
      mountStyle: 'side-y',
    },
  },
  {
    id: 'battery-2s-18650',
    kind: 'chassis-electronics',
    label: '18650 双节串联电池盒',
    badge: '76.0×21.0×41.0 mm',
    description: '高续航 7.4V 双节 18650 电池底座舱，带底护板与尾部电源线出口。',
    defaultColor: '#262a30',
    spec: {
      kind: 'chassis-electronics',
      presetId: 'battery-2s-18650',
      cavityLength: 76.0,
      cavityHeight: 21.0,
      cavityWidth: 41.0,
      wallThickness: 2.4,
      clearance: 0.45,
      wireSlot: 'rear',
      mountStyle: 'side-z',
    },
  },
  {
    id: 'battery-4aa',
    kind: 'chassis-electronics',
    label: '4×AA 干电池盒',
    badge: '64.0×18.0×58.0 mm',
    description: '安全教学 6V 四节五号电池舱，适合中小学课堂直接供电。',
    defaultColor: '#262a30',
    spec: {
      kind: 'chassis-electronics',
      presetId: 'battery-4aa',
      cavityLength: 64.0,
      cavityHeight: 18.0,
      cavityWidth: 58.0,
      wallThickness: 2.4,
      clearance: 0.45,
      wireSlot: 'rear',
      mountStyle: 'side-y',
    },
  },
  {
    id: 'n20-motor',
    kind: 'engine-servo',
    label: 'N20 微型金属减速电机',
    badge: '26.0×10.5×12.5 mm',
    description: '紧凑高扭 N20 减速电机护壳，适配轻量化轮边或后桥驱动外观舱。',
    defaultColor: '#373e47',
    spec: {
      kind: 'engine-servo',
      presetId: 'n20-motor',
      cavityLength: 26.0,
      cavityHeight: 10.5,
      cavityWidth: 12.5,
      wallThickness: 2.0,
      clearance: 0.35,
      wireSlot: 'rear',
      shaftOffsetX: 9.0,
      mountStyle: 'side-z',
      shellStyle: 'rear-drive',
      enclosureLid: true,
    },
  },
  {
    id: 'lipo-2s-compact',
    kind: 'chassis-electronics',
    label: '2S 紧凑航模锂电池',
    badge: '38.0×10.0×22.0 mm',
    description: '紧凑型 7.4V 航模电池包，配拱形油箱外观盖与尾部出线口。',
    defaultColor: '#262a30',
    spec: {
      kind: 'chassis-electronics',
      presetId: 'lipo-2s-compact',
      cavityLength: 38.0,
      cavityHeight: 10.0,
      cavityWidth: 22.0,
      wallThickness: 2.0,
      clearance: 0.4,
      wireSlot: 'rear',
      mountStyle: 'side-z',
      shellStyle: 'fuel-tank',
      enclosureLid: true,
    },
  },
  {
    id: 'l298n-mini',
    kind: 'chassis-electronics',
    label: 'TB6612 / Mini 驱动板',
    badge: '30.0×10.0×21.0 mm',
    description: '双路微型电机驱动板舱体，前后留排线槽，适合隐藏装入动力外观舱。',
    defaultColor: '#353b45',
    spec: {
      kind: 'chassis-electronics',
      presetId: 'l298n-mini',
      cavityLength: 30.0,
      cavityHeight: 10.0,
      cavityWidth: 21.0,
      wallThickness: 2.0,
      clearance: 0.4,
      wireSlot: 'both',
      mountStyle: 'side-z',
      shellStyle: 'rear-drive',
      enclosureLid: true,
    },
  },
  {
    id: 'horn-sg90',
    kind: 'servo-horn',
    label: 'SG90 舵机转十字轴',
    badge: 'Ø4.8 mm → 十字轴',
    description: '下端套入 SG90/MG90S 舵机花键，上端直连 ToyCreator 自研十字轴与双侧转向臂。',
    defaultColor: '#f5c928',
    spec: {
      kind: 'servo-horn',
      presetId: 'horn-sg90',
      cavityLength: 10,
      cavityHeight: 12,
      cavityWidth: 10,
      wallThickness: 2.2,
      clearance: 0.25,
      wireSlot: 'none',
      splineDiameter: 4.8,
      hornArms: 2,
      hornArmHoles: 2,
    },
  },
  {
    id: 'horn-mg996r',
    kind: 'servo-horn',
    label: 'MG996R 舵机转十字轴',
    badge: 'Ø5.9 mm → 十字轴',
    description: '适配 25T 标准大舵机花键，输出标准 8 mm 十字轴孔与转向拉杆孔。',
    defaultColor: '#f5c928',
    spec: {
      kind: 'servo-horn',
      presetId: 'horn-mg996r',
      cavityLength: 12,
      cavityHeight: 14,
      cavityWidth: 12,
      wallThickness: 2.4,
      clearance: 0.25,
      wireSlot: 'none',
      splineDiameter: 5.9,
      hornArms: 2,
      hornArmHoles: 2,
    },
  },
];

export const PITCH = 8;

export function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

const VALID_SHELL_STYLES = new Set<PodShellStyle>(['open-bay', 'engine-hood', 'fuel-tank', 'servo-cowling', 'rear-drive']);

function normalizeLockMount(raw?: LockedMountSpec): LockedMountSpec | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const railHalfZ = Math.max(16, Math.min(80, Math.round((Number(raw.railHalfZ) || 16) / PITCH) * PITCH));
  const rawXs = Array.isArray(raw.holeXs) ? raw.holeXs : [];
  const holeXs = [...new Set(rawXs
    .filter(n => typeof n === 'number' && Number.isFinite(n))
    .map(n => clamp(Math.round(n / PITCH) * PITCH, -120, 120)))]
    .sort((a, b) => a - b);
  if (holeXs.length < 2) return undefined;
  const mountStyle: MountStyle | undefined =
    raw.mountStyle === 'side-y' || raw.mountStyle === 'side-z' || raw.mountStyle === 'both'
      ? raw.mountStyle
      : undefined;
  return { railHalfZ, holeXs, ...(mountStyle ? { mountStyle } : {}) };
}

export function normalizeParametricSpec(raw: ParametricPodSpec): ParametricPodSpec {
  const kind: ParametricPodKind =
    raw.kind === 'engine-servo' || raw.kind === 'chassis-electronics' || raw.kind === 'servo-horn'
      ? raw.kind
      : 'chassis-electronics';
  const wireSlot: WireSlotSide =
    raw.wireSlot === 'rear' || raw.wireSlot === 'front' || raw.wireSlot === 'both' || raw.wireSlot === 'none'
      ? raw.wireSlot
      : 'rear';
  const lockMount = kind !== 'servo-horn' ? normalizeLockMount(raw.lockMount) : undefined;
  const mountStyle: MountStyle =
    lockMount?.mountStyle
      ?? (raw.mountStyle === 'side-y' || raw.mountStyle === 'side-z' || raw.mountStyle === 'both'
        ? raw.mountStyle
        : 'side-z');
  const shellStyle: PodShellStyle | undefined =
    kind !== 'servo-horn' && raw.shellStyle && VALID_SHELL_STYLES.has(raw.shellStyle)
      ? raw.shellStyle
      : undefined;
  const enclosureLid = kind !== 'servo-horn' && raw.enclosureLid === true ? true : undefined;
  const cavityLength = Math.round(clamp(Number(raw.cavityLength) || 24, 8, 160) * 10) / 10;
  const cavityHeight = Math.round(clamp(Number(raw.cavityHeight) || 16, 6, 90) * 10) / 10;
  const cavityWidth = Math.round(clamp(Number(raw.cavityWidth) || 16, 8, 120) * 10) / 10;
  const wallThickness = Math.round(clamp(Number(raw.wallThickness) || 2.2, 1.4, 5.0) * 10) / 10;
  const clearance = Math.round(clamp(Number(raw.clearance) || 0.35, 0.1, 1.5) * 100) / 100;
  const maxShaftOff = Math.max(0, cavityLength * 0.45);
  const rawShaft = Number(raw.shaftOffsetX);
  const shaftOffsetX =
    kind === 'engine-servo'
      ? Math.round(clamp(Number.isFinite(rawShaft) ? rawShaft : 0, -maxShaftOff, maxShaftOff) * 10) / 10
      : undefined;
  const rawSpline = Number(raw.splineDiameter);
  const splineDiameter =
    kind === 'servo-horn'
      ? Math.round(clamp(Number.isFinite(rawSpline) ? rawSpline : 4.8, 3.0, 9.0) * 10) / 10
      : undefined;
  const hornArms: 0 | 1 | 2 | undefined =
    kind === 'servo-horn'
      ? (raw.hornArms === 0 || raw.hornArms === 1 || raw.hornArms === 2 ? raw.hornArms : 2)
      : undefined;
  const hornArmHoles: 1 | 2 | 3 | undefined =
    kind === 'servo-horn'
      ? (raw.hornArmHoles === 1 || raw.hornArmHoles === 2 || raw.hornArmHoles === 3 ? raw.hornArmHoles : 2)
      : undefined;

  return {
    kind,
    ...(raw.presetId ? { presetId: String(raw.presetId).slice(0, 40) } : {}),
    cavityLength,
    cavityHeight,
    cavityWidth,
    wallThickness,
    clearance,
    wireSlot,
    ...(shaftOffsetX !== undefined ? { shaftOffsetX } : {}),
    ...(kind !== 'servo-horn' ? { mountStyle } : {}),
    ...(shellStyle ? { shellStyle } : {}),
    ...(enclosureLid ? { enclosureLid } : {}),
    ...(lockMount ? { lockMount } : {}),
    ...(splineDiameter !== undefined ? { splineDiameter } : {}),
    ...(hornArms !== undefined ? { hornArms } : {}),
    ...(hornArmHoles !== undefined ? { hornArmHoles } : {}),
  };
}

export function isValidParametricSpec(value: unknown): value is ParametricPodSpec {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<ParametricPodSpec>;
  if (!['engine-servo', 'chassis-electronics', 'servo-horn'].includes(String(s.kind))) return false;
  if (s.shellStyle !== undefined && !VALID_SHELL_STYLES.has(s.shellStyle)) return false;
  if (s.enclosureLid !== undefined && typeof s.enclosureLid !== 'boolean') return false;
  if (s.lockMount !== undefined) {
    if (!s.lockMount || typeof s.lockMount !== 'object') return false;
    if (typeof s.lockMount.railHalfZ !== 'number' || !Number.isFinite(s.lockMount.railHalfZ) || s.lockMount.railHalfZ < 16 || s.lockMount.railHalfZ > 80) return false;
    if (!Array.isArray(s.lockMount.holeXs) || s.lockMount.holeXs.length < 2 || s.lockMount.holeXs.some(n => typeof n !== 'number' || !Number.isFinite(n))) return false;
  }
  return (
    typeof s.cavityLength === 'number' && Number.isFinite(s.cavityLength) && s.cavityLength >= 8 && s.cavityLength <= 160 &&
    typeof s.cavityHeight === 'number' && Number.isFinite(s.cavityHeight) && s.cavityHeight >= 6 && s.cavityHeight <= 90 &&
    typeof s.cavityWidth === 'number' && Number.isFinite(s.cavityWidth) && s.cavityWidth >= 8 && s.cavityWidth <= 120 &&
    typeof s.wallThickness === 'number' && Number.isFinite(s.wallThickness) && s.wallThickness >= 1.4 && s.wallThickness <= 5.0 &&
    typeof s.clearance === 'number' && Number.isFinite(s.clearance) && s.clearance >= 0.1 && s.clearance <= 1.5
  );
}

export type PodLayout = {
  innerL: number;
  innerH: number;
  innerW: number;
  outerL: number;
  outerH: number;
  outerW: number;
  /** Cavity center X in local coordinates (0 for chassis-electronics; -shaftOffsetX for engine-servo so output shaft is strictly at X=0!) */
  bodyCenterX: number;
  bodyX0: number;
  bodyX1: number;
  /** Bottom of pod floor sits at -3.9 mm (flush with bottom of Y=0 Technic beam!) */
  bodyY0: number;
  bodyY1: number;
  /** Exact 8 mm grid Z coordinate of left/right mounting rails */
  railHalfZ: number;
  /** Exact 8 mm grid X coordinates of mounting holes (always integer multiples of 8 mm so shaft X=0 aligns!) */
  holeXs: number[];
  mountAxis: 1 | 2;
  /** True when both side-z and side-y rails are active */
  dualMount: boolean;
  /** Total span in mm [X, Y, Z] */
  overallSize: [number, number, number];
};

export function computePodLayout(rawSpec: ParametricPodSpec): PodLayout {
  const spec = normalizeParametricSpec(rawSpec);
  if (spec.kind === 'servo-horn') {
    const arms = spec.hornArms ?? 2;
    const armHoles = spec.hornArmHoles ?? 2;
    const hubR = Math.max(5.6, (spec.splineDiameter ?? 4.8) / 2 + spec.wallThickness);
    const armReach = arms > 0 ? armHoles * PITCH + 4.0 : hubR;
    const spanX = arms === 2 ? armReach * 2 : arms === 1 ? armReach + hubR : hubR * 2;
    const height = Math.max(12.0, spec.cavityHeight);
    return {
      innerL: spec.splineDiameter ?? 4.8,
      innerH: height - 8,
      innerW: spec.splineDiameter ?? 4.8,
      outerL: spanX,
      outerH: height,
      outerW: hubR * 2,
      bodyCenterX: 0,
      bodyX0: arms === 2 ? -armReach : -hubR,
      bodyX1: armReach,
      bodyY0: -4.0,
      bodyY1: height - 4.0,
      railHalfZ: 0,
      holeXs: arms === 2
        ? [...Array.from({ length: armHoles }, (_, i) => -(i + 1) * PITCH).reverse(), ...Array.from({ length: armHoles }, (_, i) => (i + 1) * PITCH)]
        : arms === 1
          ? Array.from({ length: armHoles }, (_, i) => (i + 1) * PITCH)
          : [],
      mountAxis: 1,
      dualMount: false,
      overallSize: [
        Math.round(spanX * 10) / 10,
        Math.round(height * 10) / 10,
        Math.round(hubR * 2 * 10) / 10,
      ],
    };
  }

  const innerL = spec.cavityLength + 2 * spec.clearance;
  const innerH = spec.cavityHeight + spec.clearance;
  const innerW = spec.cavityWidth + 2 * spec.clearance;
  const outerL = innerL + 2 * spec.wallThickness;
  const lidExtra = spec.enclosureLid ? Math.max(1.8, spec.wallThickness) + (spec.shellStyle === 'engine-hood' || spec.shellStyle === 'fuel-tank' ? 1.8 : 0.6) : 0;
  const outerH = innerH + spec.wallThickness + (spec.kind === 'engine-servo' ? 2.4 : 0) + lidExtra;
  const outerW = innerW + 2 * spec.wallThickness;

  // For engine-servo, lock output shaft at X=0 by shifting body center to -shaftOffsetX
  const bodyCenterX = spec.kind === 'engine-servo' ? -(spec.shaftOffsetX ?? 0) : 0;
  const bodyX0 = bodyCenterX - outerL / 2;
  const bodyX1 = bodyCenterX + outerL / 2;
  const bodyY0 = -3.9; // Flush with underside of 7.8 mm Technic beams centered at Y=0
  const bodyY1 = bodyY0 + outerH;

  // Snap left/right mounting ears strictly to 8 mm integer multiples outside the shell wall,
  // or keep them strictly locked to `spec.lockMount` so existing assembly mates stay intact.
  const lugHalfZ = 3.95;
  const railHalfZ = spec.lockMount
    ? spec.lockMount.railHalfZ
    : Math.max(16, Math.ceil((outerW / 2 + lugHalfZ - 0.8) / PITCH) * PITCH);

  // Place pin-holes at exact 8 mm integer X coordinates spanning the pod body length (or locked holes)
  let holeXs: number[];
  if (spec.lockMount) {
    holeXs = [...spec.lockMount.holeXs];
  } else {
    let minIdx = Math.ceil((bodyX0 + 2.0) / PITCH);
    let maxIdx = Math.floor((bodyX1 - 2.0) / PITCH);
    if (maxIdx - minIdx < 1) {
      minIdx = Math.floor(bodyCenterX / PITCH) - 1;
      maxIdx = minIdx + 2;
    }
    holeXs = [];
    for (let i = minIdx; i <= maxIdx; i++) holeXs.push(i * PITCH);
  }

  const mountStyle = spec.lockMount?.mountStyle ?? spec.mountStyle ?? 'side-z';
  const mountAxis: 1 | 2 = mountStyle === 'side-y' ? 1 : 2;
  const dualMount = mountStyle === 'both';

  const totalZ = Math.max(outerW, (railHalfZ + lugHalfZ) * 2);
  const totalX = Math.max(outerL, holeXs[holeXs.length - 1] - holeXs[0] + 7.6);
  return {
    innerL,
    innerH,
    innerW,
    outerL,
    outerH,
    outerW,
    bodyCenterX,
    bodyX0,
    bodyX1,
    bodyY0,
    bodyY1,
    railHalfZ,
    holeXs,
    mountAxis,
    dualMount,
    overallSize: [
      Math.round(totalX * 10) / 10,
      Math.round(outerH * 10) / 10,
      Math.round(totalZ * 10) / 10,
    ],
  };
}

/** Capture the current 8 mm mounting interface so future size edits keep all ports identical. */
export function lockMountFromSpec(rawSpec: ParametricPodSpec): LockedMountSpec | undefined {
  const spec = normalizeParametricSpec(rawSpec);
  if (spec.kind === 'servo-horn') return undefined;
  const layout = computePodLayout(spec);
  return {
    railHalfZ: layout.railHalfZ,
    holeXs: [...layout.holeXs],
    mountStyle: spec.mountStyle ?? 'side-z',
  };
}

/** Check whether a locked-mount parametric pod fits within its fixed mounting rails. */
export function validateParametricFit(rawSpec: ParametricPodSpec): string {
  const spec = normalizeParametricSpec(rawSpec);
  if (spec.kind === 'servo-horn' || !spec.lockMount) return '';
  const layout = computePodLayout(spec);
  const maxOuterHalfW = layout.railHalfZ - 3.9;
  if (layout.outerW / 2 > maxOuterHalfW + 0.01) {
    const maxCavityW = Math.max(8, Math.floor((maxOuterHalfW - spec.wallThickness - spec.clearance) * 2 * 10) / 10);
    return `内腔宽 Z 超出锁定安装轨（Z = ±${layout.railHalfZ} mm），最大允许内腔宽 ${maxCavityW} mm`;
  }
  const railMinX = layout.holeXs[0] - 3.8;
  const railMaxX = layout.holeXs[layout.holeXs.length - 1] + 3.8;
  if (layout.bodyX1 < railMinX + 4 || layout.bodyX0 > railMaxX - 4) {
    return '舱体 X 范围已脱离锁定安装耳，请调整长度或轴心偏置';
  }
  return '';
}

/** Check whether all ports referenced by `usedPortIds` still exist with identical frames. */
export function portsPreserved(before: ConnectionPort[], after: ConnectionPort[], usedPortIds?: ReadonlySet<string>): boolean {
  const afterMap = new Map(after.map(p => [p.id, p]));
  for (const p of before) {
    if (usedPortIds && !usedPortIds.has(p.id)) continue;
    const next = afterMap.get(p.id);
    if (!next || next.kind !== p.kind || next.group !== p.group) return false;
    for (let i = 0; i < 3; i++) {
      if (Math.abs(p.position[i] - next.position[i]) > 1e-4) return false;
      if (Math.abs(p.normal[i] - next.normal[i]) > 1e-4) return false;
      if (Math.abs(p.up[i] - next.up[i]) > 1e-4) return false;
    }
  }
  return true;
}

/** Deterministic exact 8 mm grid ConnectionPort generator for any parametric pod. */
export function parametricPodPorts(rawSpec: ParametricPodSpec): ConnectionPort[] {
  const spec = normalizeParametricSpec(rawSpec);
  const layout = computePodLayout(spec);
  const ports: ConnectionPort[] = [];

  if (spec.kind === 'servo-horn') {
    // Upper standard Technic cross-axle socket centered at (0, top - 4, 0) along Y!
    const topCenterY = layout.bodyY1 - 4.0;
    ports.push(
      {
        id: 'axle-top',
        group: 'central-axle',
        kind: 'axle-hole',
        position: [0, topCenterY, 0],
        normal: [0, 1, 0],
        up: [1, 0, 0],
        depth: 8,
        displayOffset: 4.3,
        label: '输出十字轴孔 · 顶侧',
      },
      {
        id: 'axle-bottom',
        group: 'central-axle',
        kind: 'axle-hole',
        position: [0, topCenterY, 0],
        normal: [0, -1, 0],
        up: [1, 0, 0],
        depth: 8,
        displayOffset: 4.3,
        label: '输出十字轴孔 · 内侧',
      },
    );
    // Lever arm pin-holes along Y at exact 8 mm pitch
    layout.holeXs.forEach((x, index) => {
      const gid = `arm-${index}`;
      ports.push(
        {
          id: `${gid}-top`,
          group: gid,
          kind: 'pin-hole',
          position: [x, topCenterY, 0],
          normal: [0, 1, 0],
          up: [1, 0, 0],
          depth: 8,
          displayOffset: 4.3,
          label: `摆臂孔 ${index + 1} · 上侧`,
        },
        {
          id: `${gid}-bottom`,
          group: gid,
          kind: 'pin-hole',
          position: [x, topCenterY, 0],
          normal: [0, -1, 0],
          up: [1, 0, 0],
          depth: 8,
          displayOffset: 4.3,
          label: `摆臂孔 ${index + 1} · 下侧`,
        },
      );
    });
    return ports;
  }

  // Left (-Z) and Right (+Z) mounting rails at Y = 0, Z = ±railHalfZ
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? 'L' : 'R';
    const sideLabel = side < 0 ? '左侧' : '右侧';
    const z = side * layout.railHalfZ;
    layout.holeXs.forEach((x, idx) => {
      const gid = `mount-${tag}-${idx}`;
      if (layout.mountAxis === 2) {
        ports.push(
          {
            id: `${gid}-out`,
            group: gid,
            kind: 'pin-hole',
            position: [x, 0, z],
            normal: [0, 0, side],
            up: [0, 1, 0],
            depth: 8,
            displayOffset: 4.3,
            label: `${sideLabel}挂载孔 ${idx + 1} · 外侧`,
          },
          {
            id: `${gid}-in`,
            group: gid,
            kind: 'pin-hole',
            position: [x, 0, z],
            normal: [0, 0, -side],
            up: [0, 1, 0],
            depth: 8,
            displayOffset: 4.3,
            label: `${sideLabel}挂载孔 ${idx + 1} · 内侧`,
          },
        );
      } else {
        ports.push(
          {
            id: `${gid}-top`,
            group: gid,
            kind: 'pin-hole',
            position: [x, 0, z],
            normal: [0, 1, 0],
            up: [1, 0, 0],
            depth: 8,
            displayOffset: 4.3,
            label: `${sideLabel}底耳孔 ${idx + 1} · 上侧`,
          },
          {
            id: `${gid}-bottom`,
            group: gid,
            kind: 'pin-hole',
            position: [x, 0, z],
            normal: [0, -1, 0],
            up: [1, 0, 0],
            depth: 8,
            displayOffset: 4.3,
            label: `${sideLabel}底耳孔 ${idx + 1} · 下侧`,
          },
        );
      }
    });

    // Optional upper mounting row (when dualMount and tall enough, placed at Y = +16 mm)
    if (layout.dualMount && layout.bodyY1 >= 20) {
      const upperXs = [layout.holeXs[0], layout.holeXs[layout.holeXs.length - 1]];
      upperXs.forEach((x, idx) => {
        const gid = `upper-${tag}-${idx}`;
        ports.push(
          {
            id: `${gid}-out`,
            group: gid,
            kind: 'pin-hole',
            position: [x, 16, z],
            normal: [0, 0, side],
            up: [0, 1, 0],
            depth: 8,
            displayOffset: 4.3,
            label: `${sideLabel}上挂孔 ${idx + 1} · 外侧`,
          },
          {
            id: `${gid}-in`,
            group: gid,
            kind: 'pin-hole',
            position: [x, 16, z],
            normal: [0, 0, -side],
            up: [0, 1, 0],
            depth: 8,
            displayOffset: 4.3,
            label: `${sideLabel}上挂孔 ${idx + 1} · 内侧`,
          },
        );
      });
    }
  }

  return ports;
}

export function parametricPodCode(spec: ParametricPodSpec): string {
  const s = normalizeParametricSpec(spec);
  if (s.kind === 'engine-servo') {
    return `TCX-P-SV${Math.round(s.cavityLength)}x${Math.round(s.cavityWidth)}`;
  }
  if (s.kind === 'servo-horn') {
    return `TCX-P-SH${Math.round((s.splineDiameter ?? 4.8) * 10)}`;
  }
  return `TCX-P-EB${Math.round(s.cavityLength)}x${Math.round(s.cavityWidth)}`;
}

export function parametricPodDefaultName(spec: ParametricPodSpec): string {
  const s = normalizeParametricSpec(spec);
  const preset = PARAMETRIC_PRESETS.find(p => p.id === s.presetId && p.kind === s.kind);
  if (preset) {
    const prefix = s.kind === 'engine-servo' ? '发动机舵机舱' : s.kind === 'servo-horn' ? '舵机转接头' : '底盘电子舱';
    return `${prefix} · ${preset.label.split(' ')[0]}`;
  }
  if (s.kind === 'engine-servo') return `自定义发动机舵机舱 (${s.cavityLength}×${s.cavityWidth})`;
  if (s.kind === 'servo-horn') return `自定义舵机转十字轴 (Ø${s.splineDiameter ?? 4.8})`;
  return `自定义底盘电子舱 (${s.cavityLength}×${s.cavityWidth})`;
}
