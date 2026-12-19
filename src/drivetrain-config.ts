import type {Endpoint} from './assembly';

export type DriveGear = {
  output: Endpoint | null;
  inputTeeth: number;
  outputTeeth: number;
  direction: 1 | -1;
};

export type DrivetrainConfig = {
  input: Endpoint | null;
  rpm: number;
  direction: 1 | -1;
  gear?: DriveGear;
};

export const defaultDrivetrain: DrivetrainConfig = {input: null, rpm: 60, direction: 1};
export const defaultDriveGear: DriveGear = {output: null, inputTeeth: 12, outputTeeth: 20, direction: -1};

export const isDriveRpm = (rpm: unknown): rpm is number =>
  typeof rpm === 'number' && Number.isFinite(rpm) && rpm > 0 && rpm <= 3000;
export const isGearTeeth = (teeth: unknown): teeth is number =>
  typeof teeth === 'number' && Number.isInteger(teeth) && teeth >= 1 && teeth <= 200;

function isEndpoint(value: unknown): value is Endpoint | null {
  if (value === null) return true;
  if (!value || typeof value !== 'object') return false;
  const endpoint = value as Partial<Endpoint>;
  return typeof endpoint.instanceId === 'string' && !!endpoint.instanceId
    && typeof endpoint.portId === 'string' && !!endpoint.portId;
}

export function validateDrivetrainConfig(value: unknown) {
  if (!value || typeof value !== 'object') throw Error('动力系统配置无效');
  const config = value as DrivetrainConfig;
  if (!isEndpoint(config.input) || !isDriveRpm(config.rpm) || ![1, -1].includes(config.direction)) {
    throw Error('动力系统输入轴、转速或方向无效');
  }
  const gear = config.gear;
  if (gear !== undefined && (!gear || !isEndpoint(gear.output) || !isGearTeeth(gear.inputTeeth)
    || !isGearTeeth(gear.outputTeeth) || ![1, -1].includes(gear.direction))) {
    throw Error('动力系统齿轮配置无效');
  }
}
