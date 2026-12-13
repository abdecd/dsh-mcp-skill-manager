import {
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react'
import type { ManagerData, McpItem, SkillItem, BuiltinItem, Exposure } from '../shared.ts'
import { exposures, sortByEnabled } from '../shared.ts'
import { Switch } from './Switch.tsx'
import styles from './McpSkillManager.module.css'

export interface McpSkillPopoverProps {
  rpc: any
  sessionId?: string | undefined
  onClose: () => void
  /** The trigger to anchor to when the menu is rendered in a portal. */
  anchorRef?: RefObject<HTMLElement | null>
  /** The menu root, used by the owner to keep portal clicks inside the popover. */
  popoverRef?: MutableRefObject<HTMLDivElement | null>
  /** Use viewport-fixed positioning to escape overflowing composer ancestors. */
  portal?: boolean
}

type ListItem =
  | { type: 'skill'; item: SkillItem }
  | { type: 'mcp'; item: McpItem }
  | { type: 'builtin'; item: BuiltinItem }

const tabs = { all: '全部', skill: 'Skills', mcp: 'MCP', builtin: '内置工具' } as const
const modeLabels = { direct: '直接调用', deferred: '按需加载', codemode: 'Code Mode' } as const
const modePaths = {
  direct: 'M13 2 4 14h7l-1 8 10-13h-8z',
  deferred: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M12 6v6l4 2',
  codemode: 'm7 7-5 5 5 5m10-10 5 5-5 5m-4-13-2 16',
} as const
type Tab = keyof typeof tabs


type PopoverPosition = {
  left: number
  top?: number | 'auto' | undefined
  bottom?: number | 'auto' | undefined
  maxHeight: number
  minHeight: number
}

const VIEWPORT_MARGIN = 12
const POPOVER_GAP = 8

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function McpSkillPopover({
  rpc,
  sessionId,
  onClose,
  anchorRef,
  popoverRef,
  portal = false,
}: McpSkillPopoverProps): ReactNode {
  const [data, setData] = useState<ManagerData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeTab, setActiveTab] = useState<Tab>('all')
  const busy = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  async function update(endpoint?: string, payload?: object) {
    if (busy.current) return
    busy.current = true
    setLoading(true)
    setError(null)
    try {
      if (!rpc) throw new Error('RPC 服务不可用')
      if (endpoint) {
        const result = await rpc.call('/mcp-skill-manager', endpoint, { ...payload, sessionId })
        if (!result?.ok) throw new Error(result?.error?.message ?? '无法更新扩展')
      }
      const result = await rpc.call('/mcp-skill-manager', 'list', { sessionId })
      if (!result?.ok) throw new Error(result?.error?.message ?? '无法读取扩展')
      setData(result.value)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      busy.current = false
      setLoading(false)
    }
  }

  useEffect(() => { void update(); searchRef.current?.focus() }, [sessionId])
  useLayoutEffect(() => { if (listRef.current) listRef.current.scrollTop = 0 }, [activeTab, searchQuery])

  const menuRef = useRef<HTMLDivElement | null>(null)
  const [portalPosition, setPortalPosition] = useState<PopoverPosition | null>(null)

  // A portal keeps the menu above the mobile composer instead of letting an
  // overflowing/translated ancestor clip or offset an absolutely positioned menu.
  useLayoutEffect(() => {
    if (!portal) {
      setPortalPosition(null)
      return
    }

    const updatePosition = () => {
      const anchor = anchorRef?.current?.getBoundingClientRect()
      const menu = menuRef.current
      if (!anchor || !menu) return

      // Use the viewport dimensions consistent with getBoundingClientRect() and position: fixed
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight
      const menuWidth = menu.offsetWidth || 340
      const computedMinHeight = Number.parseFloat(window.getComputedStyle(menu).minHeight) || 0

      const minLeft = VIEWPORT_MARGIN
      const maxLeft = Math.max(minLeft, viewportWidth - menuWidth - VIEWPORT_MARGIN)
      const left = clamp(anchor.right - menuWidth, minLeft, maxLeft)

      const spaceAbove = Math.max(
        0,
        anchor.top - POPOVER_GAP - VIEWPORT_MARGIN,
      )
      const spaceBelow = Math.max(
        0,
        viewportHeight - anchor.bottom - POPOVER_GAP - VIEWPORT_MARGIN,
      )
      const openAbove = spaceAbove >= spaceBelow
      const availableSpace = openAbove ? spaceAbove : spaceBelow
      const maxHeight = Math.max(100, Math.min(460, availableSpace))
      const minHeight = Math.min(computedMinHeight || 280, maxHeight)

      let top: number | 'auto' = 'auto'
      let bottom: number | 'auto' = 'auto'

      if (openAbove) {
        // Anchor bottom right above the button, ensuring it stays directly above the trigger
        // regardless of content height and never floats in mid-air.
        bottom = Math.max(VIEWPORT_MARGIN, viewportHeight - anchor.top + POPOVER_GAP)
        top = 'auto'
      } else {
        // Anchor top right below the button
        top = Math.max(VIEWPORT_MARGIN, anchor.bottom + POPOVER_GAP)
        bottom = 'auto'
      }

      setPortalPosition((previous) => {
        if (
          previous &&
          previous.left === left &&
          previous.top === top &&
          previous.bottom === bottom &&
          previous.maxHeight === maxHeight &&
          previous.minHeight === minHeight
        ) {
          return previous
        }
        return { left, top, bottom, maxHeight, minHeight }
      })
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    const viewport = window.visualViewport
    viewport?.addEventListener('resize', updatePosition)
    viewport?.addEventListener('scroll', updatePosition)

    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePosition)
    if (resizeObserver) {
      const anchorElement = anchorRef?.current
      if (anchorElement) {
        resizeObserver.observe(anchorElement)
        if (anchorElement.parentElement) {
          resizeObserver.observe(anchorElement.parentElement)
        }
      }
      if (menuRef.current) resizeObserver.observe(menuRef.current)
    }

    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
      viewport?.removeEventListener('resize', updatePosition)
      viewport?.removeEventListener('scroll', updatePosition)
      resizeObserver?.disconnect()
    }
  }, [anchorRef, portal, data, loading, error, searchQuery, activeTab])

  const entries = useMemo(() => {
    if (!data) return []
    const rows: ListItem[] = [
      ...[...data.projectSkills, ...data.globalSkills].map(item => ({ type: 'skill' as const, item })),
      ...[...data.projectMcps, ...data.globalMcps].map(item => ({ type: 'mcp' as const, item })),
      ...(data.builtinTools ?? []).map(item => ({ type: 'builtin' as const, item })),
    ]
    const query = searchQuery.trim().toLowerCase()
    return sortByEnabled(rows.map(row => ({ ...row, enabled: row.item.enabled }))).filter(row => {
      const text = row.type === 'mcp' ? [row.item.serverName, row.item.command, row.item.url, row.item.id]
        : [row.item.name, row.item.description, row.item.id]
      return text.some(value => value?.toLowerCase().includes(query))
    })
  }, [data, searchQuery])
  const category = (row: ListItem, tab: Tab) => tab === 'all' ? row.type !== 'builtin' : row.type === tab
  const visibleItems = entries.filter(row => category(row, activeTab))

  function tabCount(tab: Tab) {
    const items = tab === activeTab ? visibleItems : entries.filter(row => category(row, tab))
    return `${items.filter(row => row.enabled).length}/${items.length}`
  }

  function toggle(row: ListItem) {
    const enabled = !row.item.enabled
    if (row.type === 'skill') {
      const { path, parentDir, filename, isBundle } = row.item
      void update('toggle-skill', { path, parentDir, filename, isBundle, enabled })
    } else if (row.type === 'mcp') {
      const { id, serverName, scope, configPath } = row.item
      void update('toggle-mcp', { id, serverName, scope, configPath, enabled })
    } else void update('toggle-builtin', { kind: 'builtin', id: row.item.id, enabled })
  }
  function setMode(row: ListItem, exposure: Exposure) {
    void update('set-mode', { kind: row.type, id: row.item.id, exposure,
      ...(row.type === 'mcp' ? { scope: row.item.scope, configPath: row.item.configPath } : {}) })
  }

  const menuStyle: CSSProperties | undefined = portal
    ? {
        position: 'fixed',
        left: portalPosition ? `${portalPosition.left}px` : 0,
        top:
          portalPosition?.top !== undefined && portalPosition.top !== 'auto'
            ? `${portalPosition.top}px`
            : 'auto',
        bottom:
          portalPosition?.bottom !== undefined && portalPosition.bottom !== 'auto'
            ? `${portalPosition.bottom}px`
            : 'auto',
        right: 'auto',
        height: portalPosition ? `${portalPosition.maxHeight}px` : undefined,
        minHeight: portalPosition ? `${portalPosition.minHeight}px` : undefined,
        maxHeight: portalPosition ? `${portalPosition.maxHeight}px` : undefined,
        visibility: portalPosition ? 'visible' : 'hidden',
      }
    : undefined

  return (
    <div
      ref={(node) => {
        menuRef.current = node
        if (popoverRef) popoverRef.current = node
      }}
      className={styles.popoverMenu}
      style={menuStyle}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className={styles.header}>
        <div className={styles.titleArea}>
          <h4 className={styles.title}>MCP & Skills</h4>
        </div>
        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.iconBtn}
            disabled={loading} onClick={() => void update()}
            title="刷新"
            aria-label="刷新"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <path
                d="M13.65 2.35A7.95 7.95 0 0 0 8 0C3.58 0 0 3.58 0 8s3.58 8 8 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 8 14c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L9 7h7V0l-2.35 2.35z"
                fill="currentColor"
              />
            </svg>
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={onClose}
            title="关闭"
            aria-label="关闭"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <path
                d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className={styles.filterBar}>
        <input
          ref={searchRef}
          type="search" aria-label="搜索扩展"
          className={styles.searchInput}
          placeholder="搜索技能、MCP 服务或内置工具..."
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}
        />
        <div className={styles.tabs} role="group" aria-label="扩展类型">
          {(Object.keys(tabs) as Tab[]).map(tab => <button type="button" key={tab}
            aria-pressed={tab === activeTab}
            className={`${styles.tabBtn} ${tab === activeTab ? styles.tabBtnActive : ''}`}
            onClick={() => setActiveTab(tab)}>
            {tabs[tab]} ({tabCount(tab)})
          </button>)}
        </div>
      </div>
      <div className={styles.listContainer} ref={listRef} aria-busy={loading}>
        {error && <div className={styles.emptyState} role="alert" style={{ color: '#ef4444' }}>加载失败: {error}</div>}
        {!data && loading && <div className={styles.emptyState} role="status">加载中...</div>}
        {data && visibleItems.length === 0 && <div className={styles.emptyState}>
          {activeTab === 'builtin' && !data.modesAvailable ? '当前会话的工具管理不可用' : searchQuery ? '无匹配结果' : '暂无相关项'}
        </div>}
        <div className={styles.cardList}>
          {visibleItems.map(row => {
            const { item } = row
            const name = row.type === 'mcp' ? row.item.serverName : item.name
            const description = row.type === 'mcp' ? [row.item.transport, [row.item.command, ...(row.item.args ?? [])].filter(Boolean).join(' '), row.item.url].filter(Boolean).join(' · ') : row.item.description
            const folder = row.type === 'skill' ? row.item.path : row.type === 'mcp' ? row.item.configPath : undefined
            const scope = 'scope' in item ? { project: '项目', profile: 'Profile', global: '全局' }[item.scope] : ''
            const typeBadge = { skill: styles.badgeSkill, mcp: styles.badgeMcp, builtin: styles.badgeBuiltin }[row.type]
            return <div key={row.type + ':' + item.id}
              className={`${styles.itemCard} ${item.enabled ? '' : styles.itemCardDisabled}`}
              title={folder ? (row.type === 'skill' ? '点击打开对应文件夹:' : '点击打开配置文件所在目录:') + '\n' + folder : undefined}
              onClick={folder ? () => void rpc.call('/mcp-skill-manager', 'open-folder', { path: folder }).catch((e: Error) => setError(e.message)) : undefined}>
              <div className={styles.itemInfo}>
                <div className={styles.itemTitleRow}>
                  <span className={styles.itemName} title={name}>{name}</span>
                  <span className={`${styles.itemBadge} ${typeBadge}`}>{row.type === 'skill' ? 'Skill' : tabs[row.type]}</span>
                  {'scope' in item && <span className={`${styles.itemBadge} ${item.scope === 'global' ? styles.badgeGlobal : styles.badgeProject}`}>{scope}</span>}
                </div>
                {description && <div className={styles.itemDesc} title={description}>{description}</div>}
              </div>
              {row.type !== 'skill' && <div className={styles.modes} onClick={e => e.stopPropagation()} role="group" aria-label={name + ' 的工具模式'}>
                {exposures.map(mode => {
                  const selected = mode === (row.item.exposure ?? data?.defaultExposure ?? 'direct')
                  const unsupported = row.type === 'builtin' && row.item.modes && !row.item.modes.includes(mode)
                  return <button key={mode} type="button" aria-label={modeLabels[mode]}
                    title={unsupported ? '此工具不支持该模式' : !data?.modesAvailable ? '当前会话的工具管理不可用' : modeLabels[mode]}
                    aria-pressed={selected} disabled={loading || !data?.modesAvailable || unsupported}
                    onClick={() => { if (!selected) setMode(row, mode) }}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={modePaths[mode]} /></svg>
                  </button>
                })}
              </div>}
              <div className={styles.itemAction} onClick={e => e.stopPropagation()}>
                <Switch checked={item.enabled} disabled={loading} ariaLabel={'启用 ' + name} onChange={() => toggle(row)} />
              </div>
            </div>
          })}
        </div>
      </div>
    </div>
  )
}
