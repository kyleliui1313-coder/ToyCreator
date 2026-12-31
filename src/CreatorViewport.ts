import {Box3, Color, DirectionalLight, MathUtils, Mesh, Quaternion, ShadowMaterial, Vector3, VSMShadowMap} from 'three'
import {PartOutlines} from './part-outlines'
import {AssemblyEngine} from './assembly-engine'
import type {AssemblyDocument} from './assembly'
import type {Part, ViewName} from './types'

type CameraFlight = {
  started: number
  duration: number
  fromTarget: Vector3
  toTarget: Vector3
  fromDir: Vector3
  toDir: Vector3
  fromDist: number
  toDist: number
  qDelta: Quaternion
}

/** Lighting and framing for the user's preview only, outside the assembly and its exports. */
export class CreatorViewport extends AssemblyEngine {
  private readonly light = new DirectionalLight(0xffffff, .55)
  private readonly shadow = new ShadowMaterial({opacity: .24, depthWrite: false})
  private isCar = false
  private currentPresentation = 'view'
  private readonly outlines = new PartOutlines()
  private showOutlines = true

  setOutlines(enabled: boolean) {
    this.showOutlines = enabled
    this.invalidate()
  }

  protected override renderFrame() {
    super.renderFrame()
    if (this.showOutlines) this.outlines.draw(this.renderer, this.camera)
  }

  private flight: CameraFlight | null = null
  private readonly cancelFlight = () => {
    this.flight = null
  }

  constructor(host: HTMLDivElement) {
    super(host)
    this.setGrid(false, 8)
    this.setMode('view')
    this.renderer.domElement.setAttribute('aria-label', '三维预览，拖动旋转，滚轮缩放，Shift 点选增减零件，Shift 拖动框选')
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = VSMShadowMap
    this.renderer.shadowMap.autoUpdate = false
    this.light.castShadow = true
    this.light.shadow.bias = -.004
    this.light.shadow.radius = 9
    this.light.shadow.blurSamples = 12
    this.scene.add(this.light, this.light.target)
    this.ground.receiveShadow = true
    const original = this.ground.material
    if (!Array.isArray(original)) original.dispose()
    this.ground.material = this.shadow
    this.renderer.domElement.addEventListener('pointerdown', this.cancelFlight, {capture: true, passive: true})
    this.renderer.domElement.addEventListener('wheel', this.cancelFlight, {capture: true, passive: true})
  }

  protected override viewDirection(view: ViewName) {
    if (this.isCar && view === 'perspective') return new Vector3(1.16, .82, 1.5)
    return super.viewDirection(view)
  }

  private originalColors = new Map<Color, Color>()

  private restoreColors() {
    for (const [color, original] of this.originalColors) color.copy(original)
    this.originalColors.clear()
  }

  protected override allowBatching() {
    return this.selectedIds.length < 2
  }

  private applySelectionColors() {
    if (this.currentPresentation !== 'view' || this.selectedIds.length < 2) return
    const selected = new Set(this.selectedIds)
    const amber = new Color(0xff912a)
    for (const node of this.content?.children ?? []) {
      const active = selected.has(node.userData.instanceId)
      node.traverse(obj => {
        if (!(obj instanceof Mesh)) return
        for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
          if (mat.color instanceof Color && !this.originalColors.has(mat.color)) {
            this.originalColors.set(mat.color, mat.color.clone())
            if (active) mat.color.lerp(amber, .46)
            else mat.color.multiplyScalar(.28)
          }
        }
      })
    }
  }

  override selectInstance(id: string | null, portId: string | null = null, additive = false, preserve = false) {
    this.restoreColors()
    super.selectInstance(id, portId, additive, preserve)
    this.refreshBatches()
    this.applySelectionColors()
  }

  override async exportGLB() {
    this.restoreColors()
    try { return await super.exportGLB() }
    finally { this.applySelectionColors() }
  }

  override setMode(mode: string) {
    this.currentPresentation = mode
    this.restoreColors()
    super.setMode(mode)
    this.applySelectionColors()
    this.renderer.shadowMap.needsUpdate = true
  }

  override setInspection(id: string | null, showAll: boolean, distance: number) {
    super.setInspection(id, showAll, distance)
    this.renderer.shadowMap.needsUpdate = true
  }

  override fit(view: ViewName = 'perspective') {
    this.flight = null
    super.fit(view)
  }

  fitSmooth(view: ViewName = 'perspective', duration = 420) {
    if (!this.content || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.fit(view)
      return
    }
    const fromPos = this.camera.position.clone()
    const fromTarget = this.controls.target.clone()
    this.flight = null
    super.fit(view)
    const toPos = this.camera.position.clone()
    const toTarget = this.controls.target.clone()

    if (fromPos.distanceTo(toPos) < 0.8 && fromTarget.distanceTo(toTarget) < 0.8) return

    const fromOffset = fromPos.clone().sub(fromTarget)
    const toOffset = toPos.clone().sub(toTarget)
    const fromDist = Math.max(fromOffset.length(), 1)
    const toDist = Math.max(toOffset.length(), 1)
    const fromDir = fromOffset.divideScalar(fromDist)
    const toDir = toOffset.divideScalar(toDist)
    const antiAxis = Math.abs(fromDir.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)
    const qDelta = fromDir.dot(toDir) < -0.96
      ? new Quaternion().setFromAxisAngle(antiAxis, Math.PI)
      : new Quaternion().setFromUnitVectors(fromDir, toDir)

    this.controls.target.copy(fromTarget)
    this.camera.position.copy(fromPos)
    this.controls.update()

    this.flight = {
      started: performance.now(),
      duration,
      fromTarget,
      toTarget,
      fromDir,
      toDir,
      fromDist,
      toDist,
      qDelta,
    }
    this.invalidate()
  }

  protected override beforeFrame(time: number) {
    super.beforeFrame(time)
    if (this.isDriving()) this.renderer.shadowMap.needsUpdate = true
    const f = this.flight
    if (!f) return
    const raw = Math.min(1, Math.max(0, (time - f.started) / f.duration))
    const ease = 1 - Math.pow(1 - raw, 3.5)

    this.controls.target.lerpVectors(f.fromTarget, f.toTarget, ease)
    const qStep = new Quaternion().slerpQuaternions(new Quaternion(), f.qDelta, ease)
    const dir = f.fromDir.clone().applyQuaternion(qStep)
    if (f.fromDir.y >= 0.05 && f.toDir.y >= 0.05 && dir.y < 0.05) dir.y = 0.05
    dir.normalize()
    const dist = MathUtils.lerp(f.fromDist, f.toDist, ease)
    this.camera.position.copy(this.controls.target).addScaledVector(dir, dist)

    if (raw >= 1) {
      this.controls.target.copy(f.toTarget)
      this.camera.position.copy(f.toTarget).addScaledVector(f.toDir, f.toDist)
      this.flight = null
    } else {
      this.invalidate()
    }
  }

  override async sync(doc: AssemblyDocument, catalog: Part[]) {
    this.restoreColors()
    if (!await super.sync(doc, catalog)) return false
    this.outlines.sync(this.content!)
    this.isCar = doc.instances.some(part => part.partId === 'ap1-f1-front-wing')
    this.renderer.domElement.classList.toggle('car-preview', this.isCar)
    const box = new Box3().setFromObject(this.content!)
    if (box.isEmpty()) {
      this.ground.position.y = -0.15
      this.ground.visible = true
      this.renderer.shadowMap.needsUpdate = true
      this.invalidate()
      return true
    }
    const center = box.getCenter(new Vector3())
    const radius = box.getSize(new Vector3()).length() * .59
    this.content!.traverse(obj => { if (obj instanceof Mesh) obj.castShadow = true })
    this.refreshBatches()
    this.light.target.position.copy(center)
    this.light.position.set(.42, 2.5, .55).multiplyScalar(radius).add(center)
    const camera = this.light.shadow.camera
    Object.assign(camera, {left: -radius, right: radius, top: radius, bottom: -radius, far: radius * 5})
    camera.updateProjectionMatrix()
    this.ground.position.y = box.min.y - .15
    this.ground.visible = true
    // The model stays still while orbiting, so one shadow pass per edit suffices.
    this.renderer.shadowMap.needsUpdate = true
    this.applySelectionColors()
    this.invalidate()
    return true
  }

  override dispose() {
    this.flight = null
    this.restoreColors()
    this.renderer.domElement.removeEventListener('pointerdown', this.cancelFlight, {capture: true})
    this.renderer.domElement.removeEventListener('wheel', this.cancelFlight, {capture: true})
    this.outlines.dispose()
    this.light.dispose()
    this.shadow.dispose()
    this.ground.geometry.dispose()
    super.dispose()
  }
}
