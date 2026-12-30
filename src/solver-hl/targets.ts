/**
 * Unified 3D Shape Target Representation & 12-Scene Golden Benchmark Suite.
 *
 * Supports constructing LEGO-grid-aligned targets (coarse 8x3.2x8 mm + 2x sub-voxel
 * surface field + outward surface normals + per-voxel RGB colors) from:
 *   1. Composable CSG/SDF shape primitives (boxes, ellipsoids, cylinders, cones, wedges, arches)
 *   2. Arbitrary JSON primitive lists (so an LLM/VLM can synthesize ANY object for the solver!)
 *   3. Built-in 12-scene Golden Benchmark Suite spanning vehicles, architecture, organic animals,
 *      sci-fi craft, furniture, hollow vessels, and structural stress tests.
 */

import {PLATE_MM, STUD_MM} from './catalog';

export type TargetCategory = 'vehicle' | 'architecture' | 'organic' | 'furniture' | 'scifi' | 'stress';

export type VoxelTarget = {
  id: string;
  name: string;
  category: TargetCategory;
  description: string;
  nx: number;
  ny: number;
  nz: number;
  /** Coarse occupancy [nx * ny * nz] (1 = solid target cell). */
  occ: Uint8Array;
  /** 2x2x2 sub-voxel occupancy [2*nx * 2*ny * 2*nz] capturing smooth slopes/curves. */
  subOcc: Uint8Array;
  /** Per-coarse-voxel outward unit normal [nx * ny * nz * 3] float32. */
  normals: Float32Array;
  /** Per-coarse-voxel target hex color (e.g. '#c82428'). */
  colors: string[];
  /** Primary & accent theme colors for fallback/bridging. */
  primaryColor: string;
  accentColor: string;
  /** Whether the target is symmetric across X or Z (enables symmetry heuristic). */
  symmetricX?: boolean;
  symmetricZ?: boolean;
};

export type ShapePrimitive =
  | {kind: 'box'; min: [number, number, number]; max: [number, number, number]; color: string; subtract?: boolean}
  | {kind: 'ellipsoid'; center: [number, number, number]; radius: [number, number, number]; color: string; subtract?: boolean}
  | {kind: 'cylinder'; center: [number, number, number]; radius: number; height: number; axis?: 'x' | 'y' | 'z'; color: string; subtract?: boolean}
  | {kind: 'cone'; baseCenter: [number, number, number]; radius: number; height: number; color: string; subtract?: boolean}
  | {kind: 'wedge'; min: [number, number, number]; max: [number, number, number]; slopeDir: '+x' | '-x' | '+z' | '-z'; inverted?: boolean; color: string; subtract?: boolean}
  | {kind: 'pyramid'; baseCenter: [number, number, number]; halfX: number; halfZ: number; height: number; color: string; subtract?: boolean};

export type TargetSpec = {
  id: string;
  name: string;
  category: TargetCategory;
  description: string;
  /** Grid size in (studs_x, plates_y, studs_z). */
  gridSize: [number, number, number];
  primaryColor: string;
  accentColor: string;
  symmetricX?: boolean;
  symmetricZ?: boolean;
  primitives: ShapePrimitive[];
};

export function coarseIdx(x: number, y: number, z: number, ny: number, nz: number): number {
  return (x * ny + y) * nz + z;
}

export function subIdx(x: number, y: number, z: number, ny2: number, nz2: number): number {
  return (x * ny2 + y) * nz2 + z;
}

/** Evaluate signed distance (<= 0 inside) of a point in mm relative to grid origin [0..nx*8, 0..ny*3.2, 0..nz*8]. */
function evalPrimitiveInside(p: ShapePrimitive, x: number, y: number, z: number): boolean {
  switch (p.kind) {
    case 'box':
      return (
        x >= p.min[0] && x <= p.max[0] &&
        y >= p.min[1] && y <= p.max[1] &&
        z >= p.min[2] && z <= p.max[2]
      );
    case 'ellipsoid': {
      const dx = (x - p.center[0]) / Math.max(0.1, p.radius[0]);
      const dy = (y - p.center[1]) / Math.max(0.1, p.radius[1]);
      const dz = (z - p.center[2]) / Math.max(0.1, p.radius[2]);
      return dx * dx + dy * dy + dz * dz <= 1.0;
    }
    case 'cylinder': {
      const ax = p.axis ?? 'y';
      const [cx, cy, cz] = p.center;
      const hh = p.height * 0.5;
      if (ax === 'y') {
        return Math.abs(y - cy) <= hh && (x - cx) ** 2 + (z - cz) ** 2 <= p.radius ** 2;
      }
      if (ax === 'x') {
        return Math.abs(x - cx) <= hh && (y - cy) ** 2 + (z - cz) ** 2 <= p.radius ** 2;
      }
      return Math.abs(z - cz) <= hh && (x - cx) ** 2 + (y - cy) ** 2 <= p.radius ** 2;
    }
    case 'cone': {
      const [cx, by, cz] = p.baseCenter;
      if (y < by || y > by + p.height) return false;
      const t = 1.0 - (y - by) / Math.max(0.1, p.height);
      const r = p.radius * t;
      return (x - cx) ** 2 + (z - cz) ** 2 <= r * r;
    }
    case 'pyramid': {
      const [cx, by, cz] = p.baseCenter;
      if (y < by || y > by + p.height) return false;
      const t = 1.0 - (y - by) / Math.max(0.1, p.height);
      return Math.abs(x - cx) <= p.halfX * t && Math.abs(z - cz) <= p.halfZ * t;
    }
    case 'wedge': {
      if (
        x < p.min[0] || x > p.max[0] ||
        y < p.min[1] || y > p.max[1] ||
        z < p.min[2] || z > p.max[2]
      ) return false;
      const uY = (y - p.min[1]) / Math.max(0.1, p.max[1] - p.min[1]);
      let uRun = 0;
      if (p.slopeDir === '+x') uRun = (x - p.min[0]) / Math.max(0.1, p.max[0] - p.min[0]);
      else if (p.slopeDir === '-x') uRun = (p.max[0] - x) / Math.max(0.1, p.max[0] - p.min[0]);
      else if (p.slopeDir === '+z') uRun = (z - p.min[2]) / Math.max(0.1, p.max[2] - p.min[2]);
      else uRun = (p.max[2] - z) / Math.max(0.1, p.max[2] - p.min[2]);
      return p.inverted ? (uY >= uRun) : (uY <= 1.0 - uRun);
    }
  }
}

/** Rasterize a composable 3D TargetSpec into coarse + 2x sub-voxel + normal + color fields. */
export function buildTargetFromSpec(spec: TargetSpec): VoxelTarget {
  const [nx, ny, nz] = spec.gridSize;
  const nx2 = nx * 2, ny2 = ny * 2, nz2 = nz * 2;
  const subOcc = new Uint8Array(nx2 * ny2 * nz2);
  const subCol: string[] = new Array(nx2 * ny2 * nz2).fill(spec.primaryColor);

  const subDx = STUD_MM * 0.5;
  const subDy = PLATE_MM * 0.5;
  const subDz = STUD_MM * 0.5;

  for (let ix = 0; ix < nx2; ix++) {
    const wx = (ix + 0.5) * subDx;
    for (let iy = 0; iy < ny2; iy++) {
      const wy = (iy + 0.5) * subDy;
      for (let iz = 0; iz < nz2; iz++) {
        const wz = (iz + 0.5) * subDz;
        let inside = false;
        let col = spec.primaryColor;
        for (const prim of spec.primitives) {
          if (evalPrimitiveInside(prim, wx, wy, wz)) {
            if (prim.subtract) {
              inside = false;
            } else {
              inside = true;
              col = prim.color;
            }
          }
        }
        if (inside) {
          const idx = subIdx(ix, iy, iz, ny2, nz2);
          subOcc[idx] = 1;
          subCol[idx] = col;
        }
      }
    }
  }

  // Downsample 2x2x2 sub-voxels -> coarse grid occupancy & majority color
  const occ = new Uint8Array(nx * ny * nz);
  const colors: string[] = new Array(nx * ny * nz).fill(spec.primaryColor);
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) {
      for (let z = 0; z < nz; z++) {
        let count = 0;
        const colCounts = new Map<string, number>();
        for (let dx = 0; dx < 2; dx++) {
          for (let dy = 0; dy < 2; dy++) {
            for (let dz = 0; dz < 2; dz++) {
              const sIdx = subIdx(x * 2 + dx, y * 2 + dy, z * 2 + dz, ny2, nz2);
              if (subOcc[sIdx]) {
                count++;
                const c = subCol[sIdx];
                colCounts.set(c, (colCounts.get(c) ?? 0) + 1);
              }
            }
          }
        }
        const cIdx = coarseIdx(x, y, z, ny, nz);
        // Include partial boundary cells (>= 2 of 8 sub-voxels) so slopes can cleanly carve them!
        if (count >= 2) {
          occ[cIdx] = 1;
          let bestCol = spec.primaryColor;
          let bestCnt = -1;
          for (const [c, n] of colCounts) {
            if (n > bestCnt) { bestCnt = n; bestCol = c; }
          }
          colors[cIdx] = bestCol;
        }
      }
    }
  }

  // Estimate outward surface normals via centered finite differences on the 2x sub-voxel field
  const normals = new Float32Array(nx * ny * nz * 3);
  const sampleSub = (ix: number, iy: number, iz: number): number => {
    if (ix < 0 || ix >= nx2 || iy < 0 || iy >= ny2 || iz < 0 || iz >= nz2) return 0;
    return subOcc[subIdx(ix, iy, iz, ny2, nz2)];
  };

  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) {
      for (let z = 0; z < nz; z++) {
        const cIdx = coarseIdx(x, y, z, ny, nz);
        if (!occ[cIdx]) continue;
        let gx = 0, gy = 0, gz = 0;
        for (let dx = 0; dx < 2; dx++) {
          for (let dy = 0; dy < 2; dy++) {
            for (let dz = 0; dz < 2; dz++) {
              const sx = x * 2 + dx, sy = y * 2 + dy, sz = z * 2 + dz;
              gx += (sampleSub(sx - 1, sy, sz) - sampleSub(sx + 1, sy, sz)) / subDx;
              gy += (sampleSub(sx, sy - 1, sz) - sampleSub(sx, sy + 1, sz)) / subDy;
              gz += (sampleSub(sx, sy, sz - 1) - sampleSub(sx, sy, sz + 1)) / subDz;
            }
          }
        }
        const len = Math.hypot(gx, gy, gz);
        if (len > 1e-6) {
          normals[cIdx * 3] = gx / len;
          normals[cIdx * 3 + 1] = gy / len;
          normals[cIdx * 3 + 2] = gz / len;
        } else {
          normals[cIdx * 3 + 1] = 1.0;
        }
      }
    }
  }

  return {
    id: spec.id,
    name: spec.name,
    category: spec.category,
    description: spec.description,
    nx,
    ny,
    nz,
    occ,
    subOcc,
    normals,
    colors,
    primaryColor: spec.primaryColor,
    accentColor: spec.accentColor,
    symmetricX: spec.symmetricX,
    symmetricZ: spec.symmetricZ,
  };
}

/** Recolor a target's primary color cleanly (for user prompts like "搭一只蓝色小鸭子"). */
export function recolorTargetSpec(spec: TargetSpec, primaryHex?: string): TargetSpec {
  if (!primaryHex) return spec;
  const oldP = spec.primaryColor.toLowerCase();
  return {
    ...spec,
    primaryColor: primaryHex,
    primitives: spec.primitives.map(pr =>
      pr.color.toLowerCase() === oldP ? {...pr, color: primaryHex} : pr,
    ),
  };
}

/** 12-Scene Golden Benchmark Suite for Weng-Jiayi-style Heuristic Learning (HL-Arena). */
export const GOLDEN_SPECS: readonly TargetSpec[] = [
  // 1. Sleek GT Sports Car (vehicle: sloped hood, windshield, rear deck, wheel arches)
  {
    id: 'sports_car',
    name: '流线型 GT 跑车',
    category: 'vehicle',
    description: '8 格宽流线跑车，含斜坡车头、风挡座舱、轮拱与尾翼',
    gridSize: [14, 11, 8],
    primaryColor: '#c82428',
    accentColor: '#22262e',
    symmetricZ: true,
    primitives: [
      // Lower chassis skirt
      {kind: 'box', min: [8, 0, 4], max: [104, 12.8, 60], color: '#22262e'},
      // Main body beltline
      {kind: 'box', min: [4, 6.4, 2], max: [108, 19.2, 62], color: '#c82428'},
      // Sloped front hood (+X front)
      {kind: 'wedge', min: [80, 12.8, 4], max: [110, 22.4, 60], slopeDir: '+x', color: '#c82428'},
      // Cabin greenhouse
      {kind: 'box', min: [32, 19.2, 10], max: [72, 32.0, 54], color: '#1673c9'},
      // Sloped front windshield
      {kind: 'wedge', min: [72, 19.2, 10], max: [86, 32.0, 54], slopeDir: '+x', color: '#86c1e7'},
      // Fastback rear slope
      {kind: 'wedge', min: [14, 19.2, 10], max: [32, 32.0, 54], slopeDir: '-x', color: '#c82428'},
      // Rear spoiler
      {kind: 'box', min: [4, 25.6, 6], max: [14, 32.0, 58], color: '#22262e'},
      // Wheel wells (dark wheels recessed)
      {kind: 'cylinder', center: [26, 6.4, 4], radius: 7.5, height: 10, axis: 'z', color: '#22262e'},
      {kind: 'cylinder', center: [26, 6.4, 60], radius: 7.5, height: 10, axis: 'z', color: '#22262e'},
      {kind: 'cylinder', center: [86, 6.4, 4], radius: 7.5, height: 10, axis: 'z', color: '#22262e'},
      {kind: 'cylinder', center: [86, 6.4, 60], radius: 7.5, height: 10, axis: 'z', color: '#22262e'},
    ],
  },

  // 2. Stone Arch Bridge (architecture/stress: twin piers + central arch void + smooth deck)
  {
    id: 'arch_bridge',
    name: '拱桥',
    category: 'architecture',
    description: '双桥墩圆拱桥，考验跨孔桥接、反斜拱底与光面桥面',
    gridSize: [14, 12, 6],
    primaryColor: '#a0a5a9',
    accentColor: '#6c6e68',
    symmetricX: true,
    symmetricZ: true,
    primitives: [
      {kind: 'box', min: [0, 0, 0], max: [112, 32.0, 48], color: '#a0a5a9'},
      // Carve central semicircular arch tunnel along Z
      {kind: 'cylinder', center: [56, 0, 24], radius: 28, height: 60, axis: 'z', color: '#000000', subtract: true},
      // Roadway parapet rails
      {kind: 'box', min: [0, 32.0, 0], max: [112, 38.4, 8], color: '#6c6e68'},
      {kind: 'box', min: [0, 32.0, 40], max: [112, 38.4, 48], color: '#6c6e68'},
    ],
  },

  // 3. Curved Observatory Dome (architecture/organic: hemispherical curved shell)
  {
    id: 'dome_observatory',
    name: '弧顶天文台',
    category: 'architecture',
    description: '圆柱底座与半球弧顶，考验弧面斜砖与环形收口',
    gridSize: [10, 14, 10],
    primaryColor: '#f2f4f7',
    accentColor: '#2563a8',
    symmetricX: true,
    symmetricZ: true,
    primitives: [
      {kind: 'cylinder', center: [40, 9.6, 40], radius: 38, height: 19.2, axis: 'y', color: '#a0a5a9'},
      {kind: 'ellipsoid', center: [40, 19.2, 40], radius: [36, 25.6, 36], color: '#f2f4f7'},
      {kind: 'box', min: [32, 0, 68], max: [48, 19.2, 80], color: '#2563a8'},
    ],
  },

  // 4. Pitched-Roof Cottage (architecture: 45-degree gable roof + contrasting walls + doorway)
  {
    id: 'house_gable',
    name: '斜顶小屋',
    category: 'architecture',
    description: '双坡 45° 红顶小屋，含门洞与双色墙体',
    gridSize: [10, 15, 10],
    primaryColor: '#e4cd9e',
    accentColor: '#c82428',
    symmetricX: true,
    primitives: [
      // Walls
      {kind: 'box', min: [8, 0, 8], max: [72, 25.6, 72], color: '#e4cd9e'},
      // Front doorway cutout
      {kind: 'box', min: [32, 0, 64], max: [48, 19.2, 76], color: '#000000', subtract: true},
      // Dual 45° gable roof
      {kind: 'wedge', min: [4, 25.6, 4], max: [40, 48.0, 76], slopeDir: '-x', color: '#c82428'},
      {kind: 'wedge', min: [40, 25.6, 4], max: [76, 48.0, 76], slopeDir: '+x', color: '#c82428'},
      // Chimney
      {kind: 'box', min: [52, 32.0, 16], max: [64, 48.0, 28], color: '#6c6e68'},
    ],
  },

  // 5. Organic Yellow Duck (organic: rounded belly, neck, head, orange beak, tail)
  {
    id: 'duck_organic',
    name: '圆润小黄鸭',
    category: 'organic',
    description: '有机曲面动物造型，考验弧面贴合与多色分界',
    gridSize: [10, 15, 8],
    primaryColor: '#f2cd37',
    accentColor: '#fe8a18',
    symmetricZ: true,
    primitives: [
      // Rounded body
      {kind: 'ellipsoid', center: [36, 12.8, 32], radius: [28, 12.8, 24], color: '#f2cd37'},
      // Flat bottom base so it stands cleanly
      {kind: 'box', min: [16, 0, 16], max: [56, 9.6, 48], color: '#f2cd37'},
      // Tail wedge
      {kind: 'wedge', min: [2, 12.8, 20], max: [18, 25.6, 44], slopeDir: '+x', color: '#f2cd37'},
      // Neck & head
      {kind: 'cylinder', center: [58, 25.6, 32], radius: 12, height: 16.0, axis: 'y', color: '#f2cd37'},
      {kind: 'ellipsoid', center: [60, 36.8, 32], radius: [14, 11.2, 14], color: '#f2cd37'},
      // Orange beak
      {kind: 'wedge', min: [68, 30.4, 24], max: [80, 38.4, 40], slopeDir: '+x', color: '#fe8a18'},
    ],
  },

  // 6. Cantilever Tower (stress: asymmetric overhanging upper deck)
  {
    id: 'cantilever_tower',
    name: '悬挑塔楼',
    category: 'stress',
    description: '非对称大悬挑观景塔，考验反斜支撑、互锁与重心稳定',
    gridSize: [12, 15, 6],
    primaryColor: '#f2f4f7',
    accentColor: '#2563a8',
    symmetricZ: true,
    primitives: [
      // Solid grounded core shaft on left
      {kind: 'box', min: [4, 0, 8], max: [44, 48.0, 40], color: '#a0a5a9'},
      // Inverted bevel under cantilever
      {kind: 'wedge', min: [44, 22.4, 8], max: [76, 35.2, 40], slopeDir: '+x', inverted: true, color: '#6c6e68'},
      // Upper overhanging deck
      {kind: 'box', min: [4, 35.2, 4], max: [92, 48.0, 44], color: '#f2f4f7'},
      // Glass observation band
      {kind: 'box', min: [68, 38.4, 8], max: [92, 44.8, 40], color: '#2563a8'},
    ],
  },

  // 7. Modern Chair (furniture/stress: 4 thin vertical legs + seat + sloped backrest)
  {
    id: 'chair_legs',
    name: '现代座椅',
    category: 'furniture',
    description: '四细腿加靠背座椅，考验细柱连通性与座面桥接',
    gridSize: [8, 16, 8],
    primaryColor: '#884212',
    accentColor: '#e4cd9e',
    symmetricZ: true,
    primitives: [
      // 4 legs (2x2 studs each)
      {kind: 'box', min: [8, 0, 8], max: [24, 19.2, 24], color: '#582a12'},
      {kind: 'box', min: [40, 0, 8], max: [56, 19.2, 24], color: '#582a12'},
      {kind: 'box', min: [8, 0, 40], max: [24, 19.2, 56], color: '#582a12'},
      {kind: 'box', min: [40, 0, 40], max: [56, 19.2, 56], color: '#582a12'},
      // Seat cushion
      {kind: 'box', min: [8, 19.2, 8], max: [56, 25.6, 56], color: '#e4cd9e'},
      // Backrest
      {kind: 'box', min: [8, 25.6, 8], max: [20, 51.2, 56], color: '#884212'},
      {kind: 'wedge', min: [20, 25.6, 8], max: [28, 38.4, 56], slopeDir: '+x', color: '#e4cd9e'},
    ],
  },

  // 8. Coffee Mug (furniture/stress: hollow cylindrical cup + cantilevered C-handle)
  {
    id: 'coffee_mug',
    name: '马克杯',
    category: 'furniture',
    description: '中空杯身加侧面悬臂把手，考验中空结构与侧环连接',
    gridSize: [11, 13, 8],
    primaryColor: '#2563a8',
    accentColor: '#f2f4f7',
    symmetricZ: true,
    primitives: [
      // Outer mug cylinder
      {kind: 'cylinder', center: [32, 20.8, 32], radius: 26, height: 41.6, axis: 'y', color: '#2563a8'},
      // Hollow interior cavity (leaving solid base)
      {kind: 'cylinder', center: [32, 25.6, 32], radius: 16, height: 35.2, axis: 'y', color: '#000000', subtract: true},
      // Side handle (top bar, bottom bar, vertical outer grip)
      {kind: 'box', min: [54, 28.8, 24], max: [82, 35.2, 40], color: '#f2f4f7'},
      {kind: 'box', min: [54, 6.4, 24], max: [82, 12.8, 40], color: '#f2f4f7'},
      {kind: 'box', min: [72, 6.4, 24], max: [84, 35.2, 40], color: '#f2f4f7'},
    ],
  },

  // 9. Stepped 4-Way Pyramid (stress: 4-way symmetric slope convergence)
  {
    id: 'pyramid_stepped',
    name: '四面金字塔',
    category: 'architecture',
    description: '四向对称棱锥，检验四面斜坡收敛与层间错缝',
    gridSize: [10, 12, 10],
    primaryColor: '#e4cd9e',
    accentColor: '#aa7f2e',
    symmetricX: true,
    symmetricZ: true,
    primitives: [
      {kind: 'pyramid', baseCenter: [40, 0, 40], halfX: 39, halfZ: 39, height: 38.4, color: '#e4cd9e'},
      // Golden capstone
      {kind: 'pyramid', baseCenter: [40, 28.8, 40], halfX: 12, halfZ: 12, height: 9.6, color: '#aa7f2e'},
    ],
  },

  // 10. Delta-Wing Starfighter (scifi: swept wings, sloped nose, canopy, twin thrusters)
  {
    id: 'spaceship_delta',
    name: '三角翼星际战机',
    category: 'scifi',
    description: '前掠尖鼻与三角翼战机，考验大翼展薄板与多角度斜坡',
    gridSize: [14, 9, 12],
    primaryColor: '#f2f4f7',
    accentColor: '#2563a8',
    symmetricZ: true,
    primitives: [
      // Fuselage core
      {kind: 'box', min: [8, 0, 32], max: [84, 16.0, 64], color: '#f2f4f7'},
      // Sloped nose cone (+X)
      {kind: 'wedge', min: [84, 0, 36], max: [112, 16.0, 60], slopeDir: '+x', color: '#2563a8'},
      // Delta wings (swept)
      {kind: 'box', min: [8, 3.2, 4], max: [52, 9.6, 92], color: '#f2f4f7'},
      {kind: 'wedge', min: [52, 3.2, 12], max: [76, 9.6, 32], slopeDir: '+x', color: '#2563a8'},
      {kind: 'wedge', min: [52, 3.2, 64], max: [76, 9.6, 84], slopeDir: '+x', color: '#2563a8'},
      // Cockpit canopy
      {kind: 'wedge', min: [44, 16.0, 38], max: [76, 25.6, 58], slopeDir: '+x', color: '#86c1e7'},
      // Rear vertical fin
      {kind: 'wedge', min: [8, 16.0, 44], max: [32, 28.8, 52], slopeDir: '+x', color: '#c82428'},
    ],
  },

  // 11. Mecha Robot (scifi/organic: twin legs, torso, shoulder armor, visor head)
  {
    id: 'robot_mech',
    name: '机甲机器人',
    category: 'scifi',
    description: '双足机甲，考验双腿桥接躯干、肩甲与头部收口',
    gridSize: [10, 16, 6],
    primaryColor: '#2563a8',
    accentColor: '#e8a317',
    symmetricX: true,
    symmetricZ: true,
    primitives: [
      // Left & right legs
      {kind: 'box', min: [16, 0, 12], max: [32, 22.4, 36], color: '#6c6e68'},
      {kind: 'box', min: [48, 0, 12], max: [64, 22.4, 36], color: '#6c6e68'},
      // Pelvis & chest torso
      {kind: 'box', min: [16, 22.4, 8], max: [64, 38.4, 40], color: '#2563a8'},
      // Shoulder pods + arms
      {kind: 'box', min: [0, 22.4, 12], max: [16, 38.4, 36], color: '#e8a317'},
      {kind: 'box', min: [64, 22.4, 12], max: [80, 38.4, 36], color: '#e8a317'},
      // Head + visor
      {kind: 'box', min: [28, 38.4, 12], max: [52, 51.2, 36], color: '#f2f4f7'},
      {kind: 'box', min: [32, 41.6, 32], max: [48, 48.0, 38], color: '#86c1e7'},
    ],
  },

  // 12. Grand Stepped Terrace (stress: multi-tier steps + interlocking + tiled treads)
  {
    id: 'staircase_terrace',
    name: '阶梯露台',
    category: 'stress',
    description: '多层错缝阶梯平台，考验大跨度互锁与全光面踏步',
    gridSize: [12, 12, 8],
    primaryColor: '#e4cd9e',
    accentColor: '#2d8a5b',
    symmetricZ: true,
    primitives: [
      {kind: 'box', min: [0, 0, 0], max: [96, 9.6, 64], color: '#e4cd9e'},
      {kind: 'box', min: [0, 9.6, 0], max: [72, 19.2, 64], color: '#e4cd9e'},
      {kind: 'box', min: [0, 19.2, 0], max: [48, 28.8, 64], color: '#e4cd9e'},
      {kind: 'box', min: [0, 28.8, 0], max: [24, 38.4, 64], color: '#2d8a5b'},
      // Decorative side planters
      {kind: 'box', min: [48, 9.6, 0], max: [96, 16.0, 8], color: '#2d8a5b'},
      {kind: 'box', min: [48, 9.6, 56], max: [96, 16.0, 64], color: '#2d8a5b'},
    ],
  },
];

export const GOLDEN_TARGETS: readonly VoxelTarget[] = GOLDEN_SPECS.map(buildTargetFromSpec);

/** Match a natural-language Chinese/English prompt to a Golden target spec (+ optional recolor). */
export function matchPromptToTargetSpec(prompt: string, imageColor?: string): TargetSpec {
  const low = (prompt || '').toLowerCase();
  const colorMap: readonly [RegExp, string][] = [
    [/红|red/, '#c82428'],
    [/蓝|blue/, '#2563a8'],
    [/黄|金|yellow|gold/, '#f2cd37'],
    [/绿|green/, '#2d8a5b'],
    [/白|white/, '#f2f4f7'],
    [/黑|black/, '#22262e'],
    [/橙|橘|orange/, '#fe8a18'],
    [/紫|purple/, '#7a49a5'],
    [/灰|银|gray|grey|silver/, '#a0a5a9'],
    [/棕|木|brown/, '#884212'],
  ];
  let chosenColor = imageColor;
  for (const [re, hex] of colorMap) {
    if (re.test(low)) { chosenColor = hex; break; }
  }

  const keywordMatch: readonly [RegExp, string][] = [
    [/跑车|超跑|赛车|汽车|car|gt/, 'sports_car'],
    [/拱桥|桥|bridge|arch/, 'arch_bridge'],
    [/天文台|穹顶|弧顶|球|dome|igloo/, 'dome_observatory'],
    [/小屋|房子|屋|house|cottage/, 'house_gable'],
    [/鸭|动物|duck|bird/, 'duck_organic'],
    [/塔|悬挑|tower|cantilever/, 'cantilever_tower'],
    [/椅|凳|chair|seat/, 'chair_legs'],
    [/杯|马克杯|茶杯|mug|cup/, 'coffee_mug'],
    [/金字塔|棱锥|pyramid/, 'pyramid_stepped'],
    [/战机|飞船|飞机|星际|ship|fighter|jet/, 'spaceship_delta'],
    [/机甲|机器人|robot|mech/, 'robot_mech'],
    [/阶梯|楼梯|露台|stair|terrace/, 'staircase_terrace'],
  ];
  let matched = GOLDEN_SPECS[0];
  for (const [re, id] of keywordMatch) {
    if (re.test(low)) {
      matched = GOLDEN_SPECS.find(s => s.id === id) ?? matched;
      break;
    }
  }
  return recolorTargetSpec(matched, chosenColor);
}
