import type { ConnectionPort } from '../connection-catalog'
import type { Part } from '../types'

type XYZ = [number, number, number]
export type Mount = { version: 1; mode: 'A' | 'B'; key: string; origin: XYZ }
export type RacingPart = Part & { racingMount?: Mount }
type Stack = {
  owner: string
  seat: string
  underside: number
  anchor: XYZ
  halfX: number
  halfZ: number
  side?: number
}
export const pattern = (mode: 'A' | 'B') => {
  const stacks: Stack[] = [
    { owner: 'C02', seat: 'C07', anchor: [-32, 25, 0], underside: 24, halfX: 16, halfZ: 8 },
    { owner: 'C03', seat: 'C01', anchor: [8, 8, 0], underside: 6, halfX: 16, halfZ: 8 },
    { owner: 'C04', seat: 'C01', anchor: [-33, 8, 0], underside: 6, halfX: 8, halfZ: 8 },
    { owner: 'C07', seat: 'C01', anchor: [-32, 12, 0], underside: 6, halfX: 12, halfZ: 16 },
  ]
  if (mode === 'A')
    stacks.push({ owner: 'S01', seat: 'C01', anchor: [46, 8, 0], underside: 6, halfX: 8, halfZ: 4 })
  for (const x of mode === 'A' ? [-72] : [-72, 72])
    for (const side of [-1, 1]) {
      const end = x > 0 ? 'F' : 'R'
      stacks.push({
        owner: 'D02' + end + (side < 0 ? 'L' : 'R'),
        seat: 'D01' + end,
        anchor: [x, 14, side * 16],
        underside: 6,
        halfX: 4,
        halfZ: 4,
        side,
      })
    }
  return stacks.flatMap((s) =>
    [-1, 1].flatMap((a, i) =>
      [-1, 1].map((b, j) => ({
        ...s,
        index: 2 * i + j + 1,
        x: s.anchor[0] + a * s.halfX,
        y: s.anchor[1],
        z: s.anchor[2] + b * s.halfZ,
      })),
    ),
  )
}
export function mountOf(p?: Part | null) {
  const v = (p as RacingPart | undefined)?.racingMount
  if (
    v?.version === 1 &&
    (v.mode === 'A' || v.mode === 'B') &&
    typeof v.key === 'string' &&
    Array.isArray(v.origin) &&
    v.origin.length === 3 &&
    v.origin.every(Number.isFinite)
  )
    return v
}
export function mountPorts({ key, mode, origin: [ox, oy, oz] }: Mount) {
  const ports: ConnectionPort[] = []
  function port(id: string, plug: boolean, x: number, y: number, z: number, label: string, role: string) {
    ports.push({
      id,
      group: id,
      kind: plug ? 'profile-plug' : 'profile-socket',
      normal: [0, plug ? -1 : 1, 0],
      up: [0, 0, 1],
      family: 'f1r-m2-' + role,
      position: [x - ox, y - oy, z - oz],
      displayOffset: 0,
      label,
      depth: 1.5,
    })
  }
  if (key === 'nut') port('thread', false, 0, 0, 0, 'M2 螺母', 'thread')
  else
    for (const { owner, seat, index: i, x, y, z, underside } of pattern(mode)) {
      const role = owner + '-' + i
      if (key === owner) {
        port('post-' + i, true, x, y, z, '固定柱 ' + i, role)
        port('end-' + i, true, x, underside, z, '柱端螺纹 ' + i, 'thread')
        if (seat.startsWith('D01')) port('pass-' + i, true, x, 8, z, '贯穿底板 ' + i, 'pass-' + role)
      }
      if (key === seat) port('hole-' + role, false, x, y, z, owner + ' 安装孔 ' + i, role)
      if (key === 'C01' && seat.startsWith('D01'))
        port('pass-' + role, false, x, 8, z, owner + ' 底板孔 ' + i, 'pass-' + role)
    }
  return ports
}
