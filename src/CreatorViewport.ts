import {Box3, Color, DirectionalLight, Mesh, ShadowMaterial, Vector3, VSMShadowMap} from 'three'
import {AssemblyEngine} from './assembly-engine'
import type {AssemblyDocument} from './assembly'
import type {Part, ViewName} from './types'

/** Lighting and framing for the user's preview only, outside the assembly and its exports. */
export class CreatorViewport extends AssemblyEngine {
  private readonly light = new DirectionalLight(0xffffff, .55)
  private readonly shadow = new ShadowMaterial({opacity: .24, depthWrite: false})
  private isCar = false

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
  }

  protected override viewDirection(view: ViewName) {
    if (this.isCar && view === 'perspective') return new Vector3(1.16, .82, 1.5)
    return super.viewDirection(view)
  }

  private originalColors = new Map<Color,Color>()

  private restoreColors(){
    for(const [color,original] of this.originalColors)color.copy(original)
    this.originalColors.clear()
  }

  override selectInstance(id:string|null,portId:string|null=null,additive=false,preserve=false){
    this.restoreColors()
    super.selectInstance(id,portId,additive,preserve)
    if(this.selectedIds.length<2)return
    const selected=new Set(this.selectedIds)
    const amber=new Color(0xff912a)
    for(const node of this.content?.children??[]){
      const active=selected.has(node.userData.instanceId)
      node.traverse(obj=>{
        if(!(obj instanceof Mesh))return
        for(const mat of Array.isArray(obj.material)?obj.material:[obj.material]){
          if(mat.color instanceof Color&&!this.originalColors.has(mat.color)){
            this.originalColors.set(mat.color,mat.color.clone())
            if(active)mat.color.lerp(amber,.46)
            else mat.color.multiplyScalar(.28)
          }
        }
      })
    }
  }

  override async sync(doc: AssemblyDocument, catalog: Part[]) {
    this.restoreColors()
    if (!await super.sync(doc, catalog)) return false
    this.isCar = doc.instances.some(part => part.partId === 'ap1-f1-front-wing')
    this.renderer.domElement.classList.toggle('car-preview', this.isCar)
    const box = new Box3().setFromObject(this.content!)
    if (box.isEmpty()) return true
    const center = box.getCenter(new Vector3())
    const radius = box.getSize(new Vector3()).length() * .59
    this.content!.traverse(obj => { if (obj instanceof Mesh) obj.castShadow = true })
    this.light.target.position.copy(center)
    this.light.position.set(.42, 2.5, .55).multiplyScalar(radius).add(center)
    const camera = this.light.shadow.camera
    Object.assign(camera, {left: -radius, right: radius, top: radius, bottom: -radius, far: radius * 5})
    camera.updateProjectionMatrix()
    this.ground.position.y = box.min.y - .15
    this.ground.visible = true
    // The model stays still while orbiting, so one shadow pass per edit suffices.
    this.renderer.shadowMap.needsUpdate = true
    this.invalidate()
    return true
  }

  override dispose() {
    this.light.dispose()
    this.shadow.dispose()
    this.ground.geometry.dispose()
    super.dispose()
  }
}
