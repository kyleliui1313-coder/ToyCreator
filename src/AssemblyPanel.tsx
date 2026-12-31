import {useMemo,useState} from 'react'
import {AlertTriangle,Check,CheckCircle2,Copy,FilePlus2,FlipHorizontal2,Link2Off,Plus,RotateCw,Search,ShieldCheck,Trash2,Unlink,X} from 'lucide-react'
import {freePorts,type AssemblyDocument,type PartInstance,type Vec3} from './assembly'
import {palette} from './creator'
import type {Part} from './types'
import type {ValidationIssue} from './save-validation'

export type AssemblyPanelProps = {
  catalog: Part[]
  doc: AssemblyDocument | undefined
  selection: string[]
  activePortId: string | null
  busy: boolean
  error: string
  issues: ValidationIssue[]
  checking: boolean
  onClearError: () => void
  onNewBlank: () => void
  onValidate: () => void
  onFocusIssue: (ids: string[]) => void
  onQuickPlace: (part: Part) => void
  onDragStartPart: (part: Part) => void
  onDragEndPart: () => void
  onSelectPort: (portId: string | null) => void
  onSelectInstance: (id: string | null) => void
  onRotate: (axis: 0 | 1 | 2, deltaDeg: number) => void
  onSetTransform: (axis: 0 | 1 | 2, value: number, kind: 'position' | 'rotation') => void
  onColor: (label: string, hex: string) => void
  onDuplicate: () => void
  onMirror: () => void
  onDisconnect: () => void
  onDelete: () => void
}

export default function AssemblyPanel({
  catalog,
  doc,
  selection,
  activePortId,
  busy,
  error,
  issues,
  checking,
  onClearError,
  onNewBlank,
  onValidate,
  onFocusIssue,
  onQuickPlace,
  onDragStartPart,
  onDragEndPart,
  onSelectPort,
  onSelectInstance,
  onRotate,
  onSetTransform,
  onColor,
  onDuplicate,
  onMirror,
  onDisconnect,
  onDelete,
}: AssemblyPanelProps) {
  const [query, setQuery] = useState('')
  const [library, setLibrary] = useState<'all' | 'tcx' | 'appearance' | 'vehicles' | 'technic'>('all')
  const [category, setCategory] = useState('全部')

  const buildableParts = useMemo(
    () => catalog.filter(p => !p.referenceModel && !p.id.startsWith('mirror-x:')),
    [catalog],
  )

  const libraryParts = useMemo(() => {
    if (library === 'all') return buildableParts
    if (library === 'tcx') return buildableParts.filter(p => p.sourceType === 'self' || p.library === 'tcx-std' || p.id.startsWith('tcx-std-'))
    if (library === 'appearance') return buildableParts.filter(p => p.sourceType === 'appearance' || p.library === 'appearance-1' || p.library === 'appearance-2' || p.id.startsWith('ap1-') || p.id.startsWith('ap2-'))
    if (library === 'vehicles') return buildableParts.filter(p => (p.model ?? '').startsWith('/ldraw-vehicles/'))
    return buildableParts.filter(p => (p.model ?? '').startsWith('/models/parts/'))
  }, [buildableParts, library])

  const categories = useMemo(() => {
    const counts = new Map<string, number>()
    for (const p of libraryParts) {
      const cat = p.category || '其他'
      counts.set(cat, (counts.get(cat) ?? 0) + 1)
    }
    return ['全部', ...[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c)]
  }, [libraryParts])

  const filteredParts = useMemo(() => {
    const q = query.trim().toLowerCase()
    return libraryParts.filter(p => {
      if (category !== '全部' && (p.category || '其他') !== category) return false
      if (!q) return true
      return (
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.subtitle?.toLowerCase().includes(q) ?? false) ||
        (p.code?.toLowerCase().includes(q) ?? false) ||
        (p.category?.toLowerCase().includes(q) ?? false)
      )
    })
  }, [libraryParts, category, query])

  const targetId = selection[0] ?? null
  const selected: PartInstance | undefined = doc?.instances.find(i => i.id === targetId)
  const selectedPart = selected ? catalog.find(p => p.id === selected.partId) : undefined
  const selectedColor = selected?.color.toLowerCase()

  const selectedPorts = useMemo(() => {
    if (!doc || !selected) return []
    return freePorts(selected, doc.instances, doc.connections)
  }, [doc, selected])

  const selectedMateCount = useMemo(() => {
    if (!doc || !selection.length) return 0
    const ids = new Set(selection)
    return doc.connections.filter(m => ids.has(m.a.instanceId) || ids.has(m.b.instanceId)).length
  }, [doc, selection])

  function renderAxisInputs(kind: 'position' | 'rotation', values: Vec3) {
    const labels = ['X', 'Y', 'Z'] as const
    const step = kind === 'position' ? 4 : 15
    return (
      <div className="asm-vec">
        {labels.map((axisLabel, idx) => (
          <label key={axisLabel} className="asm-num">
            <span>{axisLabel}</span>
            <input
              type="number"
              step={step}
              disabled={busy}
              value={Math.round(values[idx] * 100) / 100}
              onChange={e => {
                const v = Number(e.target.value)
                if (Number.isFinite(v)) onSetTransform(idx as 0 | 1 | 2, v, kind)
              }}
            />
          </label>
        ))}
      </div>
    )
  }

  return (
    <section className="brief asm-panel" aria-label="自主装配">
      <div className="brief-head">
        <h1>自主装配</h1>
        <div className="asm-head-actions">
          <button
            type="button"
            className="button asm-mini-btn"
            disabled={busy}
            title="新建空白装配画布"
            onClick={onNewBlank}
          >
            <FilePlus2 size={14} />新建空白
          </button>
          <button
            type="button"
            className="button asm-mini-btn"
            disabled={busy || checking || !doc?.instances.length}
            title="检查连接与碰撞"
            onClick={onValidate}
          >
            <ShieldCheck size={14} />{checking ? '检查中' : '碰撞检查'}
          </button>
        </div>
      </div>

      {error && (
        <div className="asm-alert" role="alert">
          <span>{error}</span>
          <button type="button" className="button" aria-label="关闭提示" onClick={onClearError}>
            <X size={13} />
          </button>
        </div>
      )}

      {issues.length > 0 && (
        <div className="asm-issues" role="status">
          <div className="asm-issues-head">
            <AlertTriangle size={14} />
            <strong>发现 {issues.length} 处问题</strong>
          </div>
          <div className="asm-issues-list">
            {issues.slice(0, 5).map((issue, idx) => (
              <button
                key={idx}
                type="button"
                className="asm-issue-row"
                onClick={() => issue.instanceIds.length && onFocusIssue(issue.instanceIds)}
              >
                {issue.message}
              </button>
            ))}
          </div>
        </div>
      )}

      {selected && (
        <div className="asm-inspector" aria-label="选中零件属性">
          <div className="asm-inspector-head">
            <div>
              <strong>
                {selection.length > 1 ? `已选 ${selection.length} 个零件` : (selectedPart?.name ?? selected.partId)}
              </strong>
              <small>
                {selection.length === 1 ? `${selected.partId} · ` : ''}
                {selectedMateCount} 处连接
              </small>
            </div>
            <button
              type="button"
              className="button asm-icon-btn"
              title="取消选中 (Esc)"
              aria-label="取消选中"
              onClick={() => onSelectInstance(null)}
            >
              <X size={14} />
            </button>
          </div>

          <div className="asm-ops">
            <button type="button" className="button asm-mini-btn" disabled={busy} title="绕 Y 轴旋转 90° (R)" onClick={() => onRotate(1, 90)}>
              <RotateCw size={13} />Y +90°
            </button>
            <button type="button" className="button asm-mini-btn" disabled={busy} title="绕 X 轴旋转 90° (Shift+R)" onClick={() => onRotate(0, 90)}>
              <RotateCw size={13} />X +90°
            </button>
            <button type="button" className="button asm-mini-btn" disabled={busy} title="绕 Z 轴旋转 90°" onClick={() => onRotate(2, 90)}>
              <RotateCw size={13} />Z +90°
            </button>
            <button type="button" className="button asm-mini-btn" disabled={busy} title="复制选中零件 (Ctrl+D)" onClick={onDuplicate}>
              <Copy size={13} />复制
            </button>
            <button type="button" className="button asm-mini-btn" disabled={busy} title="沿 X 轴镜像复制" onClick={onMirror}>
              <FlipHorizontal2 size={13} />镜像
            </button>
            <button
              type="button"
              className="button asm-mini-btn"
              disabled={busy || selectedMateCount === 0}
              title="断开选中零件的所有连接"
              onClick={onDisconnect}
            >
              {selectedMateCount > 0 ? <Link2Off size={13} /> : <Unlink size={13} />}断开
            </button>
            <button type="button" className="button asm-mini-btn asm-danger" disabled={busy} title="删除选中零件 (Delete)" onClick={onDelete}>
              <Trash2 size={13} />删除
            </button>
          </div>

          {selection.length === 1 && (
            <>
              <div className="asm-field-group">
                <span className="asm-label">位置 (mm)</span>
                {renderAxisInputs('position', selected.position)}
              </div>
              <div className="asm-field-group">
                <span className="asm-label">旋转 (°)</span>
                {renderAxisInputs('rotation', selected.rotation)}
              </div>
            </>
          )}

          {selection.length === 1 && selectedPorts.length > 0 && (
            <div className="asm-field-group">
              <span className="asm-label">
                可用接口（点击锁定后再点零件即可吸附）
              </span>
              <div className="asm-ports">
                {selectedPorts.slice(0, 12).map(port => (
                  <button
                    key={port.id}
                    type="button"
                    className={'button asm-port-chip' + (activePortId === port.id ? ' is-active' : '')}
                    onClick={() => onSelectPort(activePortId === port.id ? null : port.id)}
                  >
                    {port.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="paints asm-paints">
            <div>
              {palette.map(([label, hex]) => (
                <button
                  key={hex}
                  type="button"
                  disabled={busy}
                  title={label}
                  aria-label={label}
                  aria-pressed={selectedColor === hex}
                  onClick={() => onColor(label, hex)}
                >
                  <span style={{background: hex}}>
                    {selectedColor === hex && <Check size={13} strokeWidth={3} />}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="asm-library">
        <div className="asm-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索零件"
            placeholder="搜索零件名、编号、分类…"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </div>

        <div className="asm-cats" role="tablist" aria-label="零件库">
          {([
            ['all', '全部库'],
            ['tcx', 'TCX 自研'],
            ['appearance', '自研外观'],
            ['vehicles', 'LDraw 车辆'],
            ['technic', '科技基础'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={library === id}
              className={'button asm-cat-chip' + (library === id ? ' is-active' : '')}
              onClick={() => { setLibrary(id); setCategory('全部') }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="asm-cats" role="tablist" aria-label="零件分类">
          {categories.map(cat => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={category === cat}
              className={'button asm-cat-chip' + (category === cat ? ' is-active' : '')}
              onClick={() => setCategory(cat)}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="asm-part-list">
          {filteredParts.map(part => (
            <div
              key={part.id}
              className="asm-part-card"
              draggable={!busy}
              onDragStart={e => {
                e.dataTransfer.setData('text/plain', part.id)
                e.dataTransfer.effectAllowed = 'copy'
                onDragStartPart(part)
              }}
              onDragEnd={() => onDragEndPart()}
              onClick={() => !busy && onQuickPlace(part)}
              title="点击直接添加（选中零件时自动吸附），或拖拽到 3D 画布放置"
            >
              <i className="asm-part-dot" style={{background: part.color || '#a7adb5'}} />
              <div className="asm-part-meta">
                <b>{part.name}</b>
                <small>{part.subtitle || part.category || part.id} · {part.id}</small>
              </div>
              <span className="asm-part-add" aria-hidden="true">
                <Plus size={14} />
              </span>
            </div>
          ))}
          {filteredParts.length === 0 && (
            <p className="asm-empty">没有找到匹配的零件</p>
          )}
        </div>
      </div>

      <small className="asm-tip">
        <CheckCircle2 size={13} />
        拖动场景零件自动磁吸，按 Tab 切换吸附孔位，Shift 框选，R 旋转，Del 删除。
      </small>
    </section>
  )
}
