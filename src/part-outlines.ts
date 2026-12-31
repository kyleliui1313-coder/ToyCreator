import {
  Color, DoubleSide, Mesh, MeshBasicMaterial, NearestFilter, OrthographicCamera,
  PlaneGeometry, Scene, ShaderMaterial, Vector2, WebGLRenderTarget,
  type Camera, type Object3D, type WebGLRenderer,
} from 'three'

// Draw only changes of visible part ID. Mesh splits, bevels and tessellation
// inside a part do not create extra lines. Proxies borrow the original geometry.
export class PartOutlines {
  private readonly ids = new Scene()
  private readonly target = new WebGLRenderTarget(1, 1, {
    minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false,
  })
  private readonly materials: MeshBasicMaterial[] = []
  private readonly copies: {source: Mesh; proxy: Mesh}[] = []
  private readonly background = new Color()
  private readonly size = new Vector2()
  private readonly overlay = new Scene()
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly ink = new ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: {
      ids: {value: this.target.texture},
      pixel: {value: new Vector2()},
      offset: {value: new Vector2()},
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0., 1.);
      }`,
    fragmentShader: `
      uniform sampler2D ids;
      uniform vec2 pixel, offset;
      varying vec2 vUv;
      float edge(vec2 pos) {
        vec3 center = texture2D(ids, pos).rgb;
        vec2 dx = vec2(pixel.x, 0.), dy = vec2(0., pixel.y);
        vec3 diff = max(abs(center - texture2D(ids, pos + dx).rgb),
                        abs(center - texture2D(ids, pos - dx).rgb));
        diff = max(diff, abs(center - texture2D(ids, pos + dy).rgb));
        diff = max(diff, abs(center - texture2D(ids, pos - dy).rgb));
        return step(.001, max(max(diff.r, diff.g), diff.b));
      }
      void main() {
        float coverage = edge(vUv + offset) + edge(vUv - offset)
                       + edge(vUv + vec2(offset.x,-offset.y))
                       + edge(vUv + vec2(-offset.x,offset.y));
        gl_FragColor = vec4(.042, .052, .075, coverage * .205);
      }`,
  })
  private readonly quad = new Mesh(new PlaneGeometry(2, 2), this.ink)

  constructor() {
    this.overlay.add(this.quad)
  }

  sync(root: Object3D) {
    this.ids.clear()
    this.copies.length = 0
    let count = 0
    for (const part of root.children) {
      if (!part.userData.instanceId) continue
      const id = ++count
      const material = this.materials[id-1] ??= new MeshBasicMaterial({
        color: new Color((id & 255)/255, ((id >> 8) & 255)/255, ((id >> 16) & 255)/255),
        side: DoubleSide, toneMapped: false,
      })
      part.traverse(source => {
        if (!(source instanceof Mesh)) return
        const proxy = new Mesh(source.geometry, material)
        proxy.matrixAutoUpdate = proxy.matrixWorldAutoUpdate = false
        proxy.matrixWorld = source.matrixWorld
        this.ids.add(proxy)
        this.copies.push({source,proxy})
      })
    }
    while (this.materials.length > count) this.materials.pop()!.dispose()
  }

  draw(renderer: WebGLRenderer, camera: Camera) {
    if (!this.copies.length) return
    renderer.getSize(this.size)
    const {x,y} = this.size
    if (!x || !y) return
    // Two samples per CSS pixel on ordinary screens, with a ceiling for large monitors.
    const scale = Math.min(2, Math.sqrt(4800000/(x*y)))
    this.target.setSize(Math.ceil(x*scale), Math.ceil(y*scale))
    this.ink.uniforms.pixel.value.set(1/this.target.width,1/this.target.height)
    // At native 2x density the mask already has a sample for every fragment.
    const spread = Math.max(0, 2-renderer.getPixelRatio())*.25
    this.ink.uniforms.offset.value.set(spread/x,spread/y)
    for (const {source,proxy} of this.copies) {
      let visible = source.layers.test(camera.layers) || source.layers.isEnabled(1)
      for (let node: Object3D|null = source; node && visible; node = node.parent) visible = node.visible
      proxy.visible = visible
    }
    const previous = renderer.getRenderTarget()
    const clear = renderer.autoClear
    const alpha = renderer.getClearAlpha()
    renderer.getClearColor(this.background)
    try {
      renderer.setRenderTarget(this.target)
      renderer.setClearColor(0, 0)
      renderer.autoClear = true
      renderer.render(this.ids, camera)
      renderer.setRenderTarget(previous)
      renderer.autoClear = false
      renderer.render(this.overlay, this.camera)
    } finally {
      renderer.setRenderTarget(previous)
      renderer.setClearColor(this.background, alpha)
      renderer.autoClear = clear
    }
  }

  dispose() {
    this.ids.clear()
    this.copies.length = 0
    this.materials.forEach(m => m.dispose())
    this.target.dispose()
    this.quad.geometry.dispose()
    this.ink.dispose()
  }
}
