import {desktopRuntime, invoke} from './desktop-runtime'

// The desktop window starts hidden. Show the composited frame even if playback stalls.
export function startSplash() {
  const splash = document.getElementById('app-splash')!
  const root = document.getElementById('root')!
  const video = splash.querySelector('video')!
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const events = new AbortController()
  const options = {signal: events.signal}
  let shown = false
  let ready = false

  function showWindow() {
    if (shown || !desktopRuntime()) return
    shown = true
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void invoke('show_main_window').catch(() => {}) // Native fallback also runs at 2.5 s.
    }))
  }

  const revealTimer = window.setTimeout(showWindow, 260)
  const deadline = window.setTimeout(dismiss, 4800)
  function dismiss() {
    if (events.signal.aborted) return
    events.abort()
    clearTimeout(revealTimer)
    clearTimeout(deadline)
    video.pause()
    root.inert = false
    splash.inert = true
    if (motion.matches || !video.classList.contains('is-ready')) {
      splash.remove()
    } else {
      splash.classList.add('is-exiting')
      window.setTimeout(() => splash.remove(), 350)
    }
    showWindow()
  }

  if (motion.matches) {
    dismiss()
    return () => {}
  }
  motion.addEventListener('change', dismiss, options)
  splash.addEventListener('click', dismiss, options)
  window.addEventListener('keydown', event => {
    if (['Escape', 'Enter', ' '].includes(event.key)) {
      event.preventDefault()
      dismiss()
    }
  }, options)

  video.addEventListener('loadeddata', () => {
    video.classList.add('is-ready')
    showWindow()
  }, options)
  video.addEventListener('ended', () => {
    if (ready) dismiss()
    else splash.classList.add('is-waiting')
  }, options)
  video.addEventListener('error', dismiss, options)
  video.muted = true
  void video.play().catch(dismiss)

  return (failed = false) => {
    ready = true
    if (failed || video.ended) dismiss()
  }
}
