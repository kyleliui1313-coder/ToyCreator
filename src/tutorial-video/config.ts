import type {Motion} from './motion'
import {createStoredSettings,pickBool,pickKey} from '../stored-settings';

export const videoAspects = {
  '16:9': {name:'16:9 横屏（B站 / YouTube）',w720:1280,h720:720,w1080:1920,h1080:1080},
  '9:16': {name:'9:16 竖屏（抖音 / 小红书）',w720:720,h720:1280,w1080:1080,h1080:1920},
  '1:1': {name:'1:1 方形',w720:720,h720:720,w1080:1080,h1080:1080},
} as const;
export type VideoAspect = keyof typeof videoAspects;

export const videoResolutions = {
  '720p': {name:'720p 高清（导出更快）'},
  '1080p': {name:'1080p 全高清'},
} as const;
export type VideoResolution = keyof typeof videoResolutions;

export const videoPaces = {
  slow: {name:'慢速教学',stepSeconds:2.1},
  normal: {name:'标准节奏',stepSeconds:1.4},
  fast: {name:'快节奏延时',stepSeconds:.85},
} as const;
export type VideoPace = keyof typeof videoPaces;

export const videoThemes = {
  manual: {name:'纯白说明书风',bg:'#f7f8fa',ink:'#1b232e',sub:'#5d6878',card:'rgba(255,255,255,0.9)',border:'rgba(27,35,46,0.12)',accent:'#d95b26',env:.85},
  studio: {name:'浅灰棚拍',bg:'#e5eaf0',ink:'#1a222d',sub:'#556172',card:'rgba(255,255,255,0.88)',border:'rgba(26,34,45,0.12)',accent:'#2563eb',env:.95},
  dark: {name:'深色科技工作台',bg:'#1c242b',ink:'#f3f6fa',sub:'#9cb0c4',card:'rgba(24,32,39,0.86)',border:'rgba(255,255,255,0.14)',accent:'#f59e0b',env:.7},
} as const;
export type VideoTheme = keyof typeof videoThemes;

export type TutorialVideoSettings = {
  motion:Motion;
  aspect:VideoAspect;
  resolution:VideoResolution;
  pace:VideoPace;
  theme:VideoTheme;
  showCaptions:boolean;
  highlight:boolean;
  showGuideArrow:boolean;
  showIntroOutro:boolean;
  soundEffects:boolean;
  cacheSessionVideo:boolean;
};

export const defaultTutorialVideoSettings:TutorialVideoSettings = {
  motion:'guide',
  aspect:'16:9',
  resolution:'720p',
  pace:'normal',
  theme:'manual',
  showCaptions:true,
  highlight:true,
  showGuideArrow:true,
  showIntroOutro:true,
  soundEffects:true,
  cacheSessionVideo:true,
};

export function videoDimensions(aspect:VideoAspect,resolution:VideoResolution):[number,number]{
  const spec=videoAspects[aspect];
  return resolution==='1080p'?[spec.w1080,spec.h1080]:[spec.w720,spec.h720];
}

const store=createStoredSettings<TutorialVideoSettings>(
  'toycreator-tutorial-video-settings',
  defaultTutorialVideoSettings,
  s=>({
    motion:'guide',
    aspect:pickKey(s.aspect,videoAspects,defaultTutorialVideoSettings.aspect),
    resolution:pickKey(s.resolution,videoResolutions,defaultTutorialVideoSettings.resolution),
    pace:pickKey(s.pace,videoPaces,defaultTutorialVideoSettings.pace),
    theme:pickKey(s.theme,videoThemes,defaultTutorialVideoSettings.theme),
    showCaptions:pickBool(s.showCaptions,defaultTutorialVideoSettings.showCaptions),
    highlight:pickBool(s.highlight,true),
    showGuideArrow:pickBool(s.showGuideArrow,defaultTutorialVideoSettings.showGuideArrow),
    showIntroOutro:pickBool(s.showIntroOutro,defaultTutorialVideoSettings.showIntroOutro),
    soundEffects:pickBool(s.soundEffects,defaultTutorialVideoSettings.soundEffects),
    cacheSessionVideo:pickBool(s.cacheSessionVideo,defaultTutorialVideoSettings.cacheSessionVideo),
  }),
);
export const readTutorialVideoSettings=store.read;
export const writeTutorialVideoSettings=store.write;
