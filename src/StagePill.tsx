import {useCallback, useLayoutEffect, useRef} from 'react'

type Box = {x: number; y: number; width: number; height: number}
const SELECTOR = 'button:is([aria-pressed=true],[aria-expanded=true])'
const pos = (x: number, y: number) => `translate3d(${x}px, ${y}px, 0)`

export default function StagePill({activeKey}: {activeKey: string}) {
  const pill = useRef<HTMLSpanElement>(null)
  const target = useRef<Box | null>(null)
  const anim = useRef<Animation | undefined>(undefined)

  const sync = useCallback((animate: boolean) => {
    const el = pill.current
    const host = el?.parentElement
    const selected = host?.querySelector<HTMLElement>(SELECTOR)
    if (!el || !host || !selected) {
      anim.current?.cancel()
      target.current = null
      el?.removeAttribute('data-active')
      return
    }

    const width = selected.offsetWidth
    const height = selected.offsetHeight
    if (!width || !height) return

    const next: Box = {x: selected.offsetLeft, y: selected.offsetTop, width, height}
    const prev = target.current
    if (
      prev &&
      Math.abs(prev.x - next.x) < 0.5 &&
      Math.abs(prev.y - next.y) < 0.5 &&
      Math.abs(prev.width - next.width) < 0.5 &&
      Math.abs(prev.height - next.height) < 0.5
    ) {
      return
    }

    const running = anim.current?.playState === 'running'
    const drawn = running ? el.getBoundingClientRect() : null
    const hostRect = running ? host.getBoundingClientRect() : null
    const had = el.hasAttribute('data-active')
    anim.current?.cancel()
    target.current = next

    el.style.width = `${next.width}px`
    el.style.height = `${next.height}px`
    el.style.transform = pos(next.x, next.y)
    el.setAttribute('data-active', '')

    if (!animate || !prev || !had || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return
    }

    const sx = hostRect && host.offsetWidth ? hostRect.width / host.offsetWidth : 1
    const sy = hostRect && host.offsetHeight ? hostRect.height / host.offsetHeight : 1
    const from: Box = drawn && hostRect
      ? {
          x: (drawn.left - hostRect.left) / (sx || 1) - host.clientLeft,
          y: (drawn.top - hostRect.top) / (sy || 1) - host.clientTop,
          width: drawn.width / (sx || 1) || prev.width,
          height: drawn.height / (sy || 1) || prev.height,
        }
      : prev
    const dx = next.x - from.x
    const stretch = Math.min(Math.abs(dx) * 0.16, 14)
    const midX = from.x + dx * 0.54 - (dx < 0 ? stretch * 0.4 : 0)

    anim.current = el.animate(
      [
        {
          transform: pos(from.x, from.y),
          width: `${from.width}px`,
          height: `${from.height}px`,
          offset: 0,
          easing: 'cubic-bezier(0.22, 0.85, 0.36, 1)',
        },
        {
          transform: pos(midX, next.y),
          width: `${next.width + stretch}px`,
          height: `${next.height}px`,
          offset: 0.44,
          easing: 'cubic-bezier(0.22, 1.16, 0.36, 1)',
        },
        {
          transform: pos(next.x, next.y),
          width: `${next.width}px`,
          height: `${next.height}px`,
          offset: 1,
        },
      ],
      {duration: 270, easing: 'linear'},
    )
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
      anim.current?.cancel()
    }
  }, [sync])

  useLayoutEffect(() => {
    sync(true)
  }, [activeKey, sync])

  return <span ref={pill} className="stage-pill" aria-hidden="true"/>
}
