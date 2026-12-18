import type { RpcTarget } from "./api"
import { displayText } from "./lib/view-model"

export type GuiServices = {
  readonly Server: ServerService
  readonly Sessions: SessionsService
  readonly Servers: ServersService
  readonly Layout: LayoutService
  readonly Toast: ToastService
  readonly Dialog: DialogService
  readonly System: SystemService
  readonly Theme: ThemeService
  readonly App: AppService
}

export type GuiEnv = {
  readonly ctx: WindowContext
  readonly services: GuiServices
  readonly changed: ScriptSignal<any[]>
  Bump(): void
  PresentationVersion(): string
  Version(extra?: MemoVersion): string
}

export function createEnv(ctx: WindowContext): GuiEnv {
  const services: GuiServices = {
    Server: ctx.GetService("Server"),
    Sessions: ctx.GetService("Sessions"),
    Servers: ctx.GetService("Servers"),
    Layout: ctx.GetService("Layout"),
    Toast: ctx.GetService("Toast"),
    Dialog: ctx.GetService("Dialog"),
    System: ctx.GetService("System"),
    Theme: ctx.GetService("Theme"),
    App: ctx.GetService("App"),
  }
  const changed = ctx.CreateSignal()
  const presentationVersion = (): string => {
    const theme = services.Theme.Current()
    return `${theme.id}|${theme.scheme}|${services.App.Locale()}`
  }
  return {
    ctx,
    services,
    changed,
    Bump() {
      changed.Fire()
    },
    PresentationVersion: presentationVersion,
    Version(extra?: MemoVersion): string {
      return `${changed.Version()}|${presentationVersion()}|${extra ?? ""}`
    },
  }
}

export function sessionTarget(env: GuiEnv, sessionId: string | undefined, directory?: string): RpcTarget {
  if (sessionId === undefined) {
    const routed = env.services.Sessions.Routed()
    if (routed !== null) return { server: routed.serverId, directory: directory ?? routed.directory }
    return directory === undefined ? {} : { directory }
  }
  const routed = env.services.Sessions.Routed()
  const session =
    routed !== null && routed.id === sessionId ? routed : env.services.Sessions.Get(sessionId)
  return {
    ...(session === null ? {} : { server: session.serverId }),
    directory: session?.directory ?? directory,
  }
}

export function activeServerTarget(env: GuiEnv): RpcTarget {
  const server = env.services.Servers.Current()
  return server === null || server === undefined ? {} : { server }
}

export function notify(
  env: GuiEnv,
  title: string,
  description: string,
  variant: "default" | "success" | "error" = "default",
): void {
  env.services.Toast.Show({ title, description: displayText(description, 800), variant })
}

export function openPanel(env: GuiEnv, sessionId?: string): void {
  env.services.Layout.OpenPanel("log", sessionId === undefined ? undefined : { sessionId, mode: "select" })
}

export function openSettings(env: GuiEnv): void {
  env.services.Layout.OpenSettings("prompt-logger")
}
