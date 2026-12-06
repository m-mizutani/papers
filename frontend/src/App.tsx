import { useCallback, useEffect, useMemo, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useMatch, useNavigate, useParams } from 'react-router'
import { ApiError, UNAUTHORIZED, api } from './api/client'
import { kindOf, rememberKind } from './api/kinds'
import type { Me, PaperKind, User, PaperView, Sidebar as SidebarData, Workspace, WorkspaceGroup } from './api/types'
import { accessOf } from './utils/access'
import { Palette, type Command } from './components/Palette'
import { Sidebar } from './components/Sidebar'
import { useTranslation } from './i18n'
import { DatabasePage } from './pages/DatabasePage'
import { LoginPage } from './pages/LoginPage'
import { OAuthAuthorizePage } from './pages/OAuthAuthorizePage'
import { PaperPage } from './pages/PaperPage'
import { PapersPage } from './pages/PapersPage'
import { SettingsPage, ShortcutList } from './pages/SettingsPage'
import { TrashPage } from './pages/TrashPage'
import { WorkspacesPage } from './pages/WorkspacesPage'
import { Modal } from './ui/Modal'
import { ToastProvider, useToast } from './ui/Toast'
import { MOD_LABEL, modKey } from './utils/keyboard'
import { initialDrawer, isNarrow } from './utils/layout'
import { loginPath } from './utils/login'
import { readPref, setLang, writePref } from './utils/prefs'
import { USER_CHANGED, browserTimeZone, setUserTimeZone } from './utils/timezone'

/** What a page may change in the shell around it. */
export interface Layout {
  drawer: boolean
  setDrawer: (open: boolean) => void
  /** What the drawer shows: the history or the comments (they share its place). */
  panel: 'history' | 'comments'
  /** Opens the drawer on a panel. */
  openPanel: (panel: 'history' | 'comments') => void
  toggleSidebar: () => void
}

const lastWorkspace = () => readPref('lastWorkspace')

/**
 * After sign-in, /: the workspace opened last, or the only one, or the
 * chooser (spec: R21).
 */
function Root({ workspaces, loaded }: { workspaces: Workspace[]; loaded: boolean }) {
  if (!loaded) return null
  const last = lastWorkspace()
  const target = workspaces.find((w) => w.id === last) ?? (workspaces.length === 1 ? workspaces[0] : undefined)
  if (target) return <Navigate to={`/ws/${target.id}`} replace />
  return <Navigate to="/workspaces" replace />
}

function Top({ title, layout }: { title: string; layout: Layout }) {
  const { t } = useTranslation()
  return (
    <header className="top">
      <button type="button" className="iconbtn" aria-label={t('toggleSidebar')} title={`${t('toggleSidebar')} (${MOD_LABEL}\\)`} onClick={layout.toggleSidebar}>☰</button>
      <div className="crumbs"><span className="crumb cur">{title}</span></div>
    </header>
  )
}

function Shell({ me, workspaces, loaded, onSignOut }: { me: Me; workspaces: Workspace[]; loaded: boolean; onSignOut: () => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const toast = useToast()
  const wsMatch = useMatch('/ws/:ws/*')
  const paperMatch = useMatch('/ws/:ws/p/:paper/*')
  const ws = wsMatch?.params.ws ?? lastWorkspace() ?? workspaces[0]?.id ?? ''
  const workspace = workspaces.find((w) => w.id === ws)
  const [sidebar, setSidebar] = useState<SidebarData>()
  const [version, setVersion] = useState(0)
  const [view, setView] = useState<PaperView>()
  const [palette, setPalette] = useState(false)
  const [help, setHelp] = useState(false)
  const [drawer, setDrawer] = useState(() => initialDrawer(readPref('drawer'), window.innerWidth))
  const [panel, setPanel] = useState<'history' | 'comments'>(() => (readPref('panel') === 'comments' ? 'comments' : 'history'))
  const [sbHidden, setSbHidden] = useState(false)
  const [sbMobile, setSbMobile] = useState(false)
  const location = useLocation()

  useEffect(() => {
    if (wsMatch?.params.ws && workspace) writePref('lastWorkspace', wsMatch.params.ws)
  }, [wsMatch?.params.ws, workspace])
  useEffect(() => {
    if (!ws) return
    let live = true
    void api.sidebar(ws).then((s) => { if (live) setSidebar(s) }).catch(() => undefined)
    return () => { live = false }
  }, [ws, version])
  useEffect(() => setSbMobile(false), [location.pathname])

  const onChanged = useCallback(() => setVersion((v) => v + 1), [])
  const layout: Layout = useMemo(() => ({
    drawer,
    // On a phone the panel covers the paper, so whether it is open is not
    // kept: it starts closed on every load and on every other paper.
    setDrawer: (open: boolean) => {
      setDrawer(open)
      if (!isNarrow(window.innerWidth)) writePref('drawer', open ? '1' : '0')
    },
    panel,
    openPanel: (p: 'history' | 'comments') => {
      setPanel(p)
      writePref('panel', p)
      setDrawer(true)
      if (!isNarrow(window.innerWidth)) writePref('drawer', '1')
    },
    toggleSidebar: () => (isNarrow(window.innerWidth) ? setSbMobile((v) => !v) : setSbHidden((v) => !v)),
  }), [drawer, panel])

  const create = useCallback(async (input: { parent?: string; visibility?: 'private' }) => {
    try {
      const p = await api.createPaper(ws, { title: '', parent: input.parent, visibility: input.visibility })
      onChanged()
      navigate(`/ws/${ws}/p/${p.id}`, { state: { focusTitle: true } })
    } catch (e) {
      toast(t('error', { message: e instanceof Error ? e.message : String(e) }))
    }
  }, [ws, navigate, onChanged, toast, t])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (modKey(e) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette(true)
      } else if (modKey(e) && e.key === '\\') {
        e.preventDefault()
        layout.toggleSidebar()
      } else if (e.key === '?' && !target.closest('input, textarea, [contenteditable="true"], .scrim')) {
        setHelp(true)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [layout])

  const paperId = paperMatch?.params.paper
  // On a phone another paper opens with the panel closed (a version of the
  // same paper keeps it open).
  useEffect(() => {
    if (isNarrow(window.innerWidth)) setDrawer(false)
  }, [paperId])
  const expand = useMemo(() => new Set(view && view.paper.id === paperId ? (view.path ?? []).map((p) => p.id) : []), [view, paperId])
  const under = view && view.paper.id === paperId && view.paper.visibility === 'public' && !view.is_home && (view.paper.parent_id || view.paper.database_id) ? { id: view.paper.id, title: view.paper.title } : undefined
  // Where the body may not be written, nothing offers to create a paper.
  const canCreate = accessOf(workspace).write.body
  const commands: Command[] = [
    ...(canCreate ? [
      { label: t('newPaper'), icon: '＋', run: () => void create({}) },
      { label: t('newPrivate'), icon: '🔒', run: () => void create({ visibility: 'private' }) },
    ] : []),
    { label: t('papers'), icon: '☰', run: () => navigate(`/ws/${ws}/papers`) },
    ...(paperId ? [{ label: t('history'), icon: '🕘', run: () => layout.openPanel('history') }] : []),
    { label: t('trash'), icon: '🗑', run: () => navigate(`/ws/${ws}/trash`) },
    { label: t('settings'), icon: '⚙', run: () => navigate('/settings') },
    { label: t('allWorkspaces'), icon: '▦', run: () => navigate('/workspaces') },
    { label: t('switchLanguage'), icon: 'あ', run: () => setLang(document.documentElement.lang === 'ja' ? 'en' : 'ja') },
  ]
  const active = location.pathname.endsWith('/papers') ? 'papers' : location.pathname.endsWith('/trash') ? 'trash' : location.pathname.startsWith('/settings') ? 'settings' : undefined
  const showDrawer = drawer && !!paperId

  if (wsMatch?.params.ws && loaded && !workspace) {
    return <div className="empty">{t('workspaceNotFound')}</div>
  }
  return (
    <div className={['app', showDrawer ? 'drawer-open' : '', sbHidden ? 'nosb' : '', sbMobile ? 'sb-mobile' : ''].filter(Boolean).join(' ')}>
      {ws && (
        <Sidebar me={me} workspaces={workspaces} ws={ws} data={sidebar} current={paperId ?? (location.pathname === `/ws/${ws}` ? sidebar?.home?.id : undefined)} expand={expand} version={version} active={active}
          onSearch={() => setPalette(true)} onNew={canCreate ? () => void create({}) : undefined} onNewInside={canCreate ? (parent) => void create({ parent }) : undefined} onSignOut={onSignOut} onChanged={onChanged} />
      )}
      <div className="sb-scrim" onClick={() => setSbMobile(false)} />
      {showDrawer && <div className="drawer-scrim" onClick={() => layout.setDrawer(false)} />}
      <Routes>
        <Route path="/ws/:ws" element={loaded && workspace ? <PaperRoute me={me} workspaces={workspaces} sidebar={sidebar} onChanged={onChanged} layout={layout} onView={setView} home /> : null} />
        <Route path="/ws/:ws/p/:paper" element={<PaperRoute me={me} workspaces={workspaces} sidebar={sidebar} onChanged={onChanged} layout={layout} onView={setView} />} />
        <Route path="/ws/:ws/p/:paper/latest" element={<PaperRoute me={me} workspaces={workspaces} sidebar={sidebar} onChanged={onChanged} layout={layout} onView={setView} version="latest" />} />
        <Route path="/ws/:ws/p/:paper/v/:n" element={<PaperRoute me={me} workspaces={workspaces} sidebar={sidebar} onChanged={onChanged} layout={layout} onView={setView} version="n" />} />
        <Route path="/ws/:ws/papers" element={<PapersPage ws={ws} me={me} homeId={workspace?.home_paper_id} onNew={canCreate ? () => void create({}) : undefined} onNewPrivate={canCreate ? () => void create({ visibility: 'private' }) : undefined} layoutTop={<Top title={t('papers')} layout={layout} />} />} />
        <Route path="/ws/:ws/trash" element={<TrashPage ws={ws} canRestore={canCreate} onChanged={onChanged} layoutTop={<Top title={t('trash')} layout={layout} />} />} />
        <Route path="/ws/:ws/search" element={<Navigate to={`/ws/${ws}`} replace />} />
        <Route path="/tokens" element={<Navigate to="/settings" replace />} />
        <Route path="/settings" element={<SettingsPage me={me} layoutTop={<Top title={t('settings')} layout={layout} />} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {palette && ws && (
        <Palette ws={ws} wsName={workspace?.name ?? ws} homeId={workspace?.home_paper_id} under={under} recent={sidebar?.recent ?? []} commands={commands} onClose={() => setPalette(false)} />
      )}
      {help && <Modal title={t('shortcuts')} onClose={() => setHelp(false)} actions={[{ label: t('done'), kind: 'primary' }]}><ShortcutList /></Modal>}
    </div>
  )
}

function PaperRoute({ me, workspaces, sidebar, onChanged, layout, onView, home, version }: {
  me: Me
  workspaces: Workspace[]
  sidebar?: SidebarData
  onChanged: () => void
  layout: Layout
  onView: (v: PaperView | undefined) => void
  home?: boolean
  version?: 'latest' | 'n'
}) {
  const { ws = '', paper, n } = useParams()
  const workspace = workspaces.find((w) => w.id === ws)
  const id = home ? workspace?.home_paper_id ?? '' : paper ?? ''
  if (!id) return null
  const v = version === 'latest' ? 'latest' : version === 'n' ? Number(n) : undefined
  return <KindSwitch key={`${id}:${v ?? ''}`} id={id} ws={ws} v={v} me={me} workspaces={workspaces} sidebar={sidebar} onChanged={onChanged} layout={layout} onView={onView} />
}

function KindSwitch({ id, ws, v, me, workspaces, sidebar, onChanged, layout, onView }: {
  id: string
  ws: string
  v: 'latest' | number | undefined
  me: Me
  workspaces: Workspace[]
  sidebar?: SidebarData
  onChanged: () => void
  layout: Layout
  onView: (v: PaperView | undefined) => void
}) {
  const [kind, setKind] = useState(() => kindOf(id))
  const onKind = useCallback((k: PaperKind | undefined) => {
    rememberKind(id, k)
    setKind(k ?? '')
  }, [id])
  // A database has no versions: its table shows for every route.
  if (kind === 'database') return <DatabasePage ws={ws} paperId={id} me={me} workspaces={workspaces} sidebar={sidebar} onChanged={onChanged} layout={layout} />
  return <PaperPage ws={ws} paperId={id} version={v} me={me} workspaces={workspaces} sidebar={sidebar} onChanged={onChanged} layout={layout} onView={onView} onKind={onKind} />
}

function Authed({ me }: { me: Me }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [groups, setGroups] = useState<WorkspaceGroup[]>([])
  const [loaded, setLoaded] = useState(false)
  const onChooser = location.pathname === '/workspaces'
  useEffect(() => {
    void api.listWorkspaces().then((r) => {
      setWorkspaces(r.workspaces)
      setGroups(r.groups ?? [])
      setLoaded(true)
    }).catch(() => setLoaded(true))
  }, [onChooser])
  const signOut = useCallback(() => {
    void api.logout().catch(() => undefined).finally(() => navigate('/login'))
  }, [navigate])

  if (location.pathname === '/') return <Root workspaces={workspaces} loaded={loaded} />
  if (location.pathname === '/workspaces') return loaded ? <WorkspacesPage me={me} workspaces={workspaces} groups={groups} onSignOut={signOut} /> : null
  if (location.pathname === '/settings/tokens') return <Navigate to="/settings" replace />
  if (location.pathname === '/oauth/authorize') return <OAuthAuthorizePage me={me} />
  return <Shell me={me} workspaces={workspaces} loaded={loaded} onSignOut={signOut} />
}

export function App() {
  const location = useLocation()
  const navigate = useNavigate()
  const [me, setMe] = useState<Me | null | undefined>(undefined)

  useEffect(() => {
    api.me().then(setMe).catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 401) setMe(null)
      else setMe(null)
    })
  }, [])

  // A user without a time zone gets the browser's, saved once; later the
  // settings change it (spec: R16).
  const unzoned = !!me && !me.user.time_zone
  useEffect(() => {
    if (!unzoned) return
    void api.updateMe({ time_zone: browserTimeZone() }).then((user) => setMe((m) => (m ? { ...m, user } : m)), () => undefined)
  }, [unzoned])
  useEffect(() => {
    const onUser = (e: Event) => {
      const user = (e as CustomEvent<User>).detail
      setMe((m) => (m ? { ...m, user } : m))
    }
    window.addEventListener(USER_CHANGED, onUser)
    return () => window.removeEventListener(USER_CHANGED, onUser)
  }, [])
  setUserTimeZone(me?.user.time_zone)

  // A call that finds the sign-in gone (it expired) goes back to sign-in.
  useEffect(() => {
    const onGone = () => {
      if (window.location.pathname === '/login') return
      navigate(loginPath(window.location.pathname, window.location.search, 'expired'), { replace: true })
      setMe(null)
    }
    window.addEventListener(UNAUTHORIZED, onGone)
    return () => window.removeEventListener(UNAUTHORIZED, onGone)
  }, [navigate])

  if (location.pathname === '/login') return <ToastProvider><LoginPage /></ToastProvider>
  if (me === undefined) return null
  if (me === null) return <Navigate to={loginPath(location.pathname, location.search)} replace />
  return <ToastProvider><Authed me={me} /></ToastProvider>
}
