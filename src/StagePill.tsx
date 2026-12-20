import {useCallback, useLayoutEffect, useRef} from 'react'

type Box = {x: number; y: number; width: number; height: number}
const SELECTOR = 'button:is([aria-pressed=true],[aria-expanded=true])'
const SPRING_MS = 380
const FADE_IN_MS = 200
const FADE_OUT_MS = 180
const STEPS = 36

// Underdamped spring (k=340, c=30, m=1): ~1.2% gentle overshoot, C1-continuous velocity.
const OMEGA0 = Math.sqrt(340)
const ZETA = 30 / (2 * OMEGA0)
const OMEGAD = OMEGA0 * Math.sqrt(1 - ZETA * ZETA)
const SIM_END = 0.48

function springSample(u: number) {
  if (u <= 0) return {p: 0, v: 0}
  if (u >= 1) return {p: 1, v: 0}
  const t = u * SIM_END
  const decay = Math.exp(-ZETA * OMEGA0 * t)
  const cos = Math.cos(OMEGAD * t)
  const sin = Math.sin(OMEGAD * t)
  const p = 1 - decay * (cos + (ZETA / Math.sqrt(1 - ZETA * ZETA)) * sin)
  const v = (OMEGA0 / Math.sqrt(1 - ZETA * ZETA)) * decay * sin
  return {p, v}
}

const PEAK_V = (() => {
  let peak = 1
  for (let i = 1; i < STEPS; i++) {
    peak = Math.max(peak, springSample(i / STEPS).v)
  }
  return peak
})()

const frameTransform = (x: number, y: number, sx: number, sy = 1) =>
  `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`

export default function StagePill({activeKey}: {activeKey: string}) {
  const pill = useRef<HTMLSpanElement>(null)
  const target = useRef<Box | null>(null)
  const anim = useRef<Animation | undefined>(undefined)
  const raf = useRef<number>(0)
  const active = useRef(false)

  const readCurrentBox = (el: HTMLSpanElement, fallback: Box): Box => {
    const raw = getComputedStyle(el).transform
    if (!raw || raw === 'none') return fallback
    const m = new DOMMatrixReadOnly(raw)
    const baseW = parseFloat(el.style.width) || fallback.width
    const baseH = parseFloat(el.style.height) || fallback.height
    return {
      x: m.m41,
      y: m.m42,
      width: Math.max(1, baseW * (m.m11 || 1)),
      height: Math.max(1, baseH * (m.m22 || 1)),
    }
  }

  const cancelPending = () => {
    if (raf.current) {
      cancelAnimationFrame(raf.current)
      raf.current = 0
    }
  }

  const sync = useCallback((animate: boolean) => {
    const el = pill.current
    const host = el?.parentElement
    const selected = host?.querySelector<HTMLElement>(SELECTOR)
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (!el || !host || !selected) {
      cancelPending()
      if (!el) return
      const wasActive = active.current
      const prev = target.current
      active.current = false
      if (!wasActive || !prev || !animate || reduce) {
        anim.current?.cancel()
        anim.current = undefined
        target.current = null
        el.style.opacity = '0'
        el.removeAttribute('data-active')
        return
      }
      const cur = readCurrentBox(el, prev)
      const curOpacity = parseFloat(getComputedStyle(el).opacity) || 1
      anim.current?.cancel()
      el.style.width = `${cur.width}px`
      el.style.height = `${cur.height}px`
      el.style.transform = frameTransform(cur.x, cur.y, 1, 1)
      el.style.opacity = '0'
      const shrinkX = cur.x + cur.width * 0.03
      const shrinkY = cur.y + cur.height * 0.03
      const fade = el.animate(
        [
          {transform: frameTransform(cur.x, cur.y, 1, 1), opacity: curOpacity},
          {transform: frameTransform(shrinkX, shrinkY, 0.94, 0.94), opacity: 0},
        ],
        {duration: FADE_OUT_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)'},
      )
      anim.current = fade
      fade.onfinish = () => {
        if (anim.current === fade && !active.current) {
          anim.current = undefined
          target.current = null
          el.removeAttribute('data-active')
        }
      }
      return
    }

    const width = selected.offsetWidth
    const height = selected.offsetHeight
    if (!width || !height) return

    const next: Box = {x: selected.offsetLeft, y: selected.offsetTop, width, height}
    const prev = target.current
    const wasActive = active.current
    const sameBox =
      prev &&
      Math.abs(prev.x - next.x) < 0.5 &&
      Math.abs(prev.y - next.y) < 0.5 &&
      Math.abs(prev.width - next.width) < 0.5 &&
      Math.abs(prev.height - next.height) < 0.5

    if (sameBox && wasActive) return

    const hadPendingRaf = raf.current !== 0
    cancelPending()

    const isRunning = anim.current?.playState === 'running'
    const from: Box | null = prev ? (isRunning || hadPendingRaf ? readCurrentBox(el, prev) : prev) : null
    const fromOpacity = isRunning || hadPendingRaf ? parseFloat(getComputedStyle(el).opacity) || 1 : wasActive ? 1 : 0

    anim.current?.cancel()
    anim.current = undefined
    target.current = next
    active.current = true
    el.setAttribute('data-active', '')

    // Apply final layout box once; all motion runs on GPU compositor transform + opacity.
    el.style.width = `${next.width}px`
    el.style.height = `${next.height}px`

    if (!animate || reduce) {
      el.style.transform = frameTransform(next.x, next.y, 1, 1)
      el.style.opacity = '1'
      return
    }

    if (!from || (!wasActive && fromOpacity < 0.05)) {
      const startX = next.x + next.width * 0.03
      const startY = next.y + next.height * 0.03
      el.style.transform = frameTransform(startX, startY, 0.94, 0.94)
      el.style.opacity = '0'
      raf.current = requestAnimationFrame(() => {
        raf.current = 0
        if (!active.current || pill.current !== el) return
        el.style.transform = frameTransform(next.x, next.y, 1, 1)
        el.style.opacity = '1'
        const enter = el.animate(
          [
            {transform: frameTransform(startX, startY, 0.94, 0.94), opacity: 0},
            {transform: frameTransform(next.x, next.y, 1, 1), opacity: 1},
          ],
          {duration: FADE_IN_MS, easing: 'cubic-bezier(0.16, 1, 0.3, 1)'},
        )
        anim.current = enter
      })
      return
    }

    const startSx = from.width / next.width
    const startSy = from.height / next.height
    const dx = next.x - from.x
    const maxStretch = Math.min(Math.abs(dx) * 0.055, 6)

    // Hold start pose during the synchronous render frame so heavy React/WebGL work never eats frame 0.
    el.style.transform = frameTransform(from.x, from.y, startSx, startSy)
    el.style.opacity = String(fromOpacity)

    const keyframes: Keyframe[] = []
    for (let i = 0; i <= STEPS; i++) {
      const u = i / STEPS
      const {p, v} = springSample(u)
      const stretchPx = maxStretch * Math.max(0, v / PEAK_V)
      const w = from.width + (next.width - from.width) * p + stretchPx
      const h = from.height + (next.height - from.height) * p
      const x = from.x + dx * p - (dx < 0 ? stretchPx * 0.55 : stretchPx * 0.45)
      const y = from.y + (next.y - from.y) * p
      const op = fromOpacity < 1 ? Math.min(1, fromOpacity + (1 - fromOpacity) * Math.min(1, u * 3)) : 1
      keyframes.push({
        offset: u,
        transform: frameTransform(x, y, w / next.width, h / next.height),
        opacity: op,
      })
    }

    raf.current = requestAnimationFrame(() => {
      raf.current = 0
      if (!active.current || pill.current !== el) return
      el.style.transform = frameTransform(next.x, next.y, 1, 1)
      el.style.opacity = '1'
      const glide = el.animate(keyframes, {duration: SPRING_MS, easing: 'linear'})
      anim.current = glide
    })
  }, [])

  useLayoutEffect(() => {
    const host = pill.current?.parentElement
    if (!host) return
    const observer = new ResizeObserver(() => sync(false))
    observer.observe(host)
    for (const child of host.children) {
      if (child !== pill.current) observer.observe(child)
    }
    return () => {
      observer.disconnect()
      cancelPending()
      anim.current?.cancel()
    }
  }, [sync])

  useLayoutEffect(() => {
    sync(true)
  }, [activeKey, sync])

  return <span ref={pill} className="stage-pill" aria-hidden="true"/>
}
