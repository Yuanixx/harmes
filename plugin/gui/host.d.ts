/**
 * Minimal ambient declarations for the OpenCode Desktop GUI plugin contract 1.23.
 *
 * This is a hand-written subset of the host's generated `opencode.d.ts` (produced by
 * `opencode-desktop.exe --write-plugin-types <dir>`), covering only what the Harmes panel
 * uses. It lets `tsc -p gui/tsconfig.json` and editors check `plugin/gui` without vendoring
 * the host's ~15k-line generated file. The generated types remain the source of truth:
 * re-run `--write-plugin-types` after a host upgrade and compare before relying on a field
 * that is not listed here.
 */

type Color = string
type UiSize = number | "full" | `${number}%`
type MemoVersion = string | number | boolean | null | undefined
type IconName = string
type Role = "none" | "group" | "region" | "button" | "link" | "switch" | "checkbox" | "radio" | "tab" | "list" | "listitem" | "heading" | "img" | "status" | "timer" | "alert"
type FontWeight = "regular" | "medium" | "semibold" | "bold" | number
type UiAlign = "start" | "center" | "end" | "stretch"
type UiJustify = "start" | "center" | "end" | "between"
type UiDirection = "col" | "row" | "box"
type ButtonVariant = "neutral" | "contrast" | "primary" | "ghost" | "ghost-muted" | "outline" | "danger" | "submit"
type ControlSize = "small" | "normal" | "large"
type PanelMobileKind = "tab" | "menu" | "drawer"

interface UiNode {
  readonly __uiNode?: never
}

interface UiEvent {
  kind: string
  key?: string
  keyName?: string
  value?: string
  text?: string
  checked?: boolean
  entered?: boolean
  first?: number
  last?: number
}
type UiHandler = (event: UiEvent) => void

interface View {
  readonly dark: boolean
  readonly reducedMotion: boolean
  Memo(key: string, version: MemoVersion, build: () => UiNode | null | undefined): UiNode | null
  Handler(callback: UiHandler): UiHandler
}

interface UiLayoutProps {
  key?: string
  w?: UiSize
  h?: UiSize
  minW?: number
  minH?: number
  maxW?: number
  maxH?: number
  grow?: number
  shrink?: boolean
  pad?: number
  px?: number
  py?: number
  pt?: number
  pr?: number
  pb?: number
  pl?: number
  m?: number
  mx?: number
  my?: number
  mt?: number
  mr?: number
  mb?: number
  ml?: number
  opacity?: number
  role?: Role
  label?: string
  help?: string
  helpOpen?: boolean
  cursor?: string
  gap?: number
  align?: UiAlign
  justify?: UiJustify
  wrap?: boolean
  cols?: number
  fill?: Color
  hover?: Color
  press?: Color
  selected?: boolean
  border?: Color
  borderWidth?: number
  borderSides?: number[]
  radius?: number
  clip?: boolean | number
}

interface UiBoxProps extends UiLayoutProps {
  direction?: UiDirection
  center?: boolean
}

interface UiFrameProps extends UiBoxProps {
  scrollY?: boolean
  scrollX?: boolean
  stickyTop?: number
  focusable?: boolean
  disabled?: boolean
  focusGroup?: boolean
  focusReturn?: string
  keys?: string[]
  onKey?: UiHandler
  onPress?: UiHandler
  onHover?: UiHandler
  onScroll?: UiHandler
}

interface UiTextProps extends UiLayoutProps {
  size?: number
  weight?: FontWeight
  lineHeight?: number
  color?: Color
  mono?: boolean
  tabular?: boolean
  wrap?: boolean
  noWrap?: boolean
  truncate?: boolean
  selectable?: boolean
  textAlign?: UiAlign
  maxLines?: number
}

interface UiIconProps extends UiLayoutProps {
  size?: number
  color?: Color
  tone?: "success" | "warning" | "danger" | "accent"
  spin?: boolean
}

interface UiButtonProps extends UiLayoutProps {
  text?: string
  icon?: IconName
  variant?: ButtonVariant
  size?: ControlSize
  disabled?: boolean
  loading?: boolean
  pressed?: boolean
  onPress?: UiHandler
}

interface UiIconButtonProps extends UiLayoutProps {
  icon: IconName
  label?: string
  variant?: ButtonVariant
  size?: ControlSize
  disabled?: boolean
  pressed?: boolean
  onPress?: UiHandler
}

interface UiBadgeProps extends UiLayoutProps {
  text: string
  variant?: "neutral" | "accent" | "subtle" | "warning" | "danger" | "success"
  icon?: IconName
  mono?: boolean
}

interface UiProgressBarProps extends UiLayoutProps {
  value?: number
  max?: number
  tone?: "accent" | "success" | "warning" | "danger" | "neutral"
  height?: number
  indeterminate?: boolean
}

interface UiTabItem {
  id: string
  label: string
  icon?: IconName
  badge?: string
  disabled?: boolean
}

interface UiTabsProps extends UiLayoutProps {
  items: UiTabItem[]
  value: string
  variant?: "pill" | "underline"
  size?: "small" | "normal"
  onChange?: UiHandler
}

interface UiCollapsibleProps extends UiLayoutProps {
  title: string
  open: boolean
  icon?: IconName
  badge?: string
  size?: "small" | "normal"
  onToggle?: UiHandler
}

interface UiVirtualListProps extends UiLayoutProps {
  count: number
  estimatedRowHeight: number
  version: MemoVersion
  renderRow: (index: number) => UiNode
  rowKey?: (index: number) => string
  gap?: number
  onVisibleRows?: UiHandler
}

interface UiSegmentedItem {
  id: string
  label: string
  icon?: IconName
}

interface UiSegmentedProps extends UiLayoutProps {
  items: UiSegmentedItem[]
  value: string
  onChange?: UiHandler
  showLabels?: boolean
}

interface UiPillProps extends UiLayoutProps {
  text: string
  icon?: IconName
  tone?: "success" | "warning" | "danger" | "accent"
  pressed?: boolean
  onPress?: UiHandler
}

interface UiSelectOption {
  value: string
  label: string
}

interface UiSelectProps extends UiLayoutProps {
  value?: string
  placeholder?: string
  options: UiSelectOption[]
  disabled?: boolean
  onChange?: UiHandler
}

interface UiCheckboxProps extends UiLayoutProps {
  text: string
  description?: string
  checked: boolean
  disabled?: boolean
  onChange?: UiHandler
}

interface UiDividerProps extends UiLayoutProps {
  vertical?: boolean
  color?: Color
}

interface UiLibrary {
  box(props: UiBoxProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  row(props: UiBoxProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  col(props: UiBoxProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  frame(props: UiFrameProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  spacer(props?: UiLayoutProps): UiNode
  divider(props?: UiDividerProps): UiNode
  text(content: string | number, props?: UiTextProps): UiNode
  icon(name: IconName, props?: UiIconProps): UiNode
  button(props: UiButtonProps): UiNode
  iconButton(props: UiIconButtonProps): UiNode
  badge(props: UiBadgeProps): UiNode
  progressBar(props: UiProgressBarProps): UiNode
  tabs(props: UiTabsProps): UiNode
  collapsible(props: UiCollapsibleProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  virtualList(props: UiVirtualListProps): UiNode
  segmented(props: UiSegmentedProps): UiNode
  pill(props: UiPillProps): UiNode
  select(props: UiSelectProps): UiNode
  checkbox(props: UiCheckboxProps): UiNode
  loader(props?: UiLayoutProps): UiNode
}

// ---- host services (subset used by the panel)

interface Connection {
  readonly Connected: boolean
  Disconnect(): void
}

interface Signal<T extends unknown[] = []> {
  Connect(callback: (...args: T) => void): Connection
  Once(callback: (...args: T) => void): Connection
  Wait(): Promise<T extends [] ? void : T extends [infer Single] ? Single : T>
}

interface ScriptSignal<T extends unknown[] = []> {
  Connect(callback: (...args: T) => void): Connection
  Fire(...args: T): void
  Version(): number
}

interface ServerResponse<T = any> {
  ok: boolean
  status: number
  json?: T
  text: string
  error?: string
}

interface ServerEvent<T = any> {
  type: string
  data: T
  serverId: string
  server?: string
  directory?: string
}

interface ServerEventOptions {
  server?: string
  allServers?: boolean
}

interface ServerService {
  RpcAsync<T = any, TInput = any>(rpcId: string, method: string, input?: TInput, options?: unknown): Promise<ServerResponse<T>>
  OnEvent<T = any>(prefix: string, options?: ServerEventOptions): Signal<[ServerEvent<T>]>
  IsLive(): boolean
  CanWrite(): boolean
  readonly Connected: Signal<[boolean]>
}

interface SessionsService {
  Routed(): { id: string } | null
  readonly RoutedChanged: Signal<[{ id: string } | undefined]>
}

interface DialogService {
  PromptAsync(opts: {
    title: string
    body?: string
    placeholder?: string
    confirmLabel?: string
    cancelLabel?: string
  }): Promise<string | null>
}

interface LayoutService {
  OpenPanel(panelId: string, options?: { sessionId?: string; background?: boolean; mode?: string }): void
  TogglePanel(panelId: string, options?: { sessionId?: string; background?: boolean; mode?: string }): void
  ClosePanel(panelId: string, options?: { sessionId?: string }): void
  PanelState(panelId: string, sessionId?: string): "closed" | "listed" | "selected" | "visible"
  Narrow(): boolean
}

interface ToastService {
  Info(title: string, description?: string): unknown
  Error(title: string, description?: string): unknown
}

interface StoreValue<T> {
  Get(): T
  Set(value: T): void
  Version(): number
  readonly Changed: Signal<[T]>
}

interface StoreService {
  Value<T>(name: string, defaultValue: T): StoreValue<T>
  SessionValue<T>(name: string, defaultValue: T): StoreValue<T>
}

interface SystemService {
  CopyText(text: string): void
  Now(): number
}

interface AppService {
  readonly Version: string
  PluginOptions(): Record<string, any>
}

interface PanelProps {
  sessionId: string
  directory: string
  instance?: string
  active: boolean
  placement: "side" | "mobile"
  restored?: boolean
  width: number
  height: number
  compact?: boolean
}

interface PanelSpec {
  id: string
  title: string
  description?: string
  icon?: IconName
  order?: number
  wide?: boolean
  width?: number
  transient?: boolean
  launcher?: boolean
  first?: boolean
  fallback?: boolean
  mobile?: { title: string; order: number; kind: PanelMobileKind; icon?: IconName; cached?: boolean }
  enabled?: boolean | ((sessionId: string) => boolean)
  render: (view: View, props: PanelProps) => UiNode | null | undefined
  onClose?: (props: PanelProps) => void
  onFocus?: (props: PanelProps) => void
}

interface CommandSpec {
  id: string
  title: string
  description?: string
  keywords?: string
  group?: string
  order?: number
  bind?: string
  slash?: { name: string; arguments?: boolean; after?: string }
  run: (input?: string) => any
}

type SlotName = "session.header"

interface SessionHeaderSlotProps {
  sessionId?: string
  directory?: string
  server?: string
  /** The timeline is on screen. */
  active?: boolean
  /** The title needs the room, so draw the compact form. */
  compact?: boolean
}

interface SlotSpec<K extends SlotName = SlotName> {
  /** Its id within the plugin. */
  id: string
  /** The slot. */
  at: K
  /** Ascending order. */
  order?: number
  /** Draws its content, or `null | undefined` for nothing. */
  render: (view: View, props: SessionHeaderSlotProps) => UiNode | null | undefined
}

interface Contribution {
  Withdraw(): void
  Refresh(): void
}

interface WindowContext<TOptions = Record<string, unknown>> {
  readonly id: string
  readonly contract: string
  readonly options: Readonly<TOptions>
  CreateSignal<T extends unknown[] = any[]>(): ScriptSignal<T>
  GetService(name: "Server"): ServerService
  GetService(name: "Sessions"): SessionsService
  GetService(name: "Dialog"): DialogService
  GetService(name: "Layout"): LayoutService
  GetService(name: "Toast"): ToastService
  GetService(name: "Store"): StoreService
  GetService(name: "System"): SystemService
  GetService(name: "App"): AppService
  AddCommand(spec: CommandSpec): unknown
  AddPanel(spec: PanelSpec): unknown
  AddSlot<K extends SlotName>(spec: SlotSpec<K>): Contribution
}

interface PluginHalf {
  readonly __opencodeBrand: "PluginHalf"
}

interface PluginLibrary {
  readonly contract: string
  defineWindow<TOptions = Record<string, unknown>>(setup: (ctx: WindowContext<TOptions>) => void): PluginHalf
}

interface TaskLibrary {
  readonly signal: AbortSignal
  spawn<A extends unknown[], R = unknown>(callback: (...args: A) => R, ...args: A): unknown
  defer<A extends unknown[], R = unknown>(callback: (...args: A) => R, ...args: A): unknown
  delay<A extends unknown[], R = unknown>(seconds: number, callback: (...args: A) => R, ...args: A): unknown
  wait(seconds?: number): Promise<number>
}

declare const task: TaskLibrary
declare const console: {
  log(...args: any[]): void
  info(...args: any[]): void
  warn(...args: any[]): void
  error(...args: any[]): void
  debug(...args: any[]): void
}
declare function setTimeout<A extends unknown[] = []>(callback: (...args: A) => unknown, ms?: number, ...args: A): number
declare function clearTimeout(id?: number | null): void

declare module "@opencode/plugin" {
  const plugin: PluginLibrary
  export default plugin
}

declare module "@opencode/ui" {
  const ui: UiLibrary
  export default ui
}
