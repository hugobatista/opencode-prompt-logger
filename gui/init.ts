import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { promptLogApi, type RpcTarget } from "./api"
import {
  activeServerTarget,
  createEnv,
  notify,
  openPanel,
  openSettings,
  sessionTarget,
  type GuiEnv,
} from "./env"
import type { LoggingIndicatorTone } from "./lib/logging-indicator"
import { scopeLabel } from "./lib/session-scope"
import { toggleSessionArmed } from "./lib/session-scope-client"
import { errorMessage } from "./lib/ui-support"
import { createLoggingMonitor } from "./logging"
import { createPanel } from "./panel"
import { createSettingsPage } from "./settings"

function iconName(tone: LoggingIndicatorTone | "unknown"): string {
  if (tone === "recording") return "record-on"
  if (tone === "paused") return "record-paused"
  return "record-off"
}

function routedTarget(env: GuiEnv): RpcTarget {
  const routed = env.services.Sessions.Routed()
  if (routed === null) return activeServerTarget(env)
  return { server: routed.serverId, directory: routed.directory }
}

module.exports = plugin.defineWindow((ctx) => {
  const env = createEnv(ctx)
  const panel = createPanel(env)
  const settings = createSettingsPage(env)

  let refreshLoggingContributions = (): void => {}
  const monitor = createLoggingMonitor(env, () => refreshLoggingContributions())

  function masterEnabled(): boolean {
    // Read the shared signal version so reactive contribution checks follow
    // logging status changes as well as explicit contribution refreshes.
    env.changed.Version()
    return monitor.MasterFor(routedTarget(env))
  }

  function masterForSession(sessionId: string | undefined, directory?: string): boolean {
    env.changed.Version()
    return monitor.MasterFor(sessionTarget(env, sessionId, directory))
  }

  const logCommand = ctx.AddCommand({
    id: "log",
    title: "Prompt log",
    description: "Inspect the assembled prompt and the raw request body",
    group: "Prompt logger",
    section: "session",
    slash: { name: "prompt-log" },
    enabled: () => masterEnabled(),
    run: () => {
      if (!masterEnabled()) {
        notify(env, "Prompt logger", "Prompt logger is disabled.")
        return
      }
      const routed = env.services.Sessions.Routed()
      if (routed === null) {
        // The settings page is global: logging can be enabled before a
        // session exists, which is exactly when you need it.
        openSettings(env)
        return
      }
      openPanel(env, routed.id)
    },
  })

  const settingsCommand = ctx.AddCommand({
    id: "settings",
    title: "Prompt logger settings",
    description: "Configure logging and maintain the prompt log without a session",
    group: "Prompt logger",
    section: "general",
    run: () => openSettings(env),
  })

  const logOnlyCommand = ctx.AddCommand({
    id: "log-only-session",
    title: "Log only this session",
    description: "Record model requests for this session and pause the others",
    group: "Prompt logger",
    section: "session",
    slash: { name: "prompt-log-only" },
    enabled: () => masterEnabled(),
    run: async () => {
      if (!masterEnabled()) {
        notify(env, "Prompt logger", "Prompt logger is disabled.")
        return
      }
      const routed = env.services.Sessions.Routed()
      if (routed === null) {
        notify(env, "Prompt logger", "Open a session first.")
        return
      }
      try {
        const api = promptLogApi(env.services.Server, sessionTarget(env, routed.id, routed.directory))
        const result = await toggleSessionArmed(api, routed.id)
        notify(
          env,
          "Prompt logger",
          `logging: ${scopeLabel(result.sessionScope, result.settings.capture, routed.id)}`,
          "success",
        )
      } catch (cause) {
        notify(env, "Prompt logger", errorMessage(cause), "error")
      }
    },
  })

  const panelContribution = ctx.AddPanel({
    id: "log",
    title: "Prompt log",
    description: "Assembled prompt and request body",
    icon: "record",
    width: 520,
    fallback: true,
    // The session.panel menu item below is the explicit launcher; avoid a
    // second automatic launcher card from the panel contribution.
    launcher: false,
    mobile: {
      title: "Prompt log",
      order: 55,
      kind: "tab",
      icon: "record",
      cached: true,
    },
    enabled: (sessionId) => masterForSession(sessionId),
    render: (view, props) => panel.renderPanel(view, props),
    onClose: (props) => panel.closePanel(props.sessionId, props.directory),
  })

  const menuContribution = ctx.AddMenuItem({
    menu: "session.panel",
    id: "log",
    title: "Prompt log",
    description: "Assembled prompt and request body",
    icon: "record",
    when: (target) => masterForSession(target),
    run: (target) => {
      const sessionId = target ?? env.services.Sessions.Routed()?.id
      if (sessionId === undefined) return
      if (!masterForSession(sessionId)) {
        notify(env, "Prompt logger", "Prompt logger is disabled.")
        return
      }
      openPanel(env, sessionId)
    },
  })

  const titlebarContribution = ctx.AddTitlebarItem({
    id: "recording",
    show: () => {
      const routed = env.services.Sessions.Routed()
      if (routed === null) return undefined
      const target = { server: routed.serverId, directory: routed.directory }
      const indicator = monitor.Indicator(target, routed.id)
      if (indicator === undefined || indicator.tone === "off") return undefined
      return {
        label: indicator.detail,
        title: `Prompt logger · ${indicator.label}`,
        icon: iconName(indicator.tone),
      }
    },
    run: () => {
      const routed = env.services.Sessions.Routed()
      if (routed !== null) openPanel(env, routed.id)
    },
  })

  const headerContribution = ctx.AddSlot({
    id: "log-header",
    at: "session.header",
    render: (view, props) => {
      const sessionId = props.sessionId
      if (sessionId === undefined) return null
      const target = sessionTarget(env, sessionId, props.directory)
      const snapshot = monitor.State(target)
      if (snapshot.master === false) return null
      const indicator = monitor.Indicator(target, sessionId)
      const detail =
        indicator?.detail ??
        (snapshot.unavailable ? "Prompt logger status is unavailable" : "Loading the prompt logger status…")
      const tone = indicator?.tone ?? "unknown"
      const compact = props.compact === true
      return view.Memo(
        `header-${sessionId}`,
        env.Version(`${sessionId}|${compact}|${detail}|${snapshot.master}|${snapshot.loaded}|${snapshot.unavailable}`),
        () => {
          if (compact) {
            return ui.iconButton({
              key: `log-header-${sessionId}`,
              icon: iconName(tone),
              label: `Prompt log: ${detail}`,
              help: detail,
              size: "small",
              variant: tone === "recording" ? "ghost" : "ghost-muted",
              onPress: () => openPanel(env, sessionId),
            })
          }
          return ui.button({
            key: `log-header-${sessionId}`,
            text: "Prompt log",
            icon: iconName(tone),
            help: detail,
            size: "small",
            variant: tone === "recording" ? "ghost" : "ghost-muted",
            onPress: () => openPanel(env, sessionId),
          })
        },
      )
    },
  })

  ctx.AddSettingsPage({
    id: "prompt-logger",
    title: "Prompt logger",
    description:
      "The assembled system prompt and raw provider bodies, stored on the server. Settings are stored on the server and shared by the TUI and Desktop.",
    icon: "record",
    entries: settings.entries,
    render: (view, props) => settings.render(view, props),
    renderActions: (view) => settings.renderActions(view),
  })

  const refreshable = [
    logCommand,
    settingsCommand,
    logOnlyCommand,
    panelContribution,
    menuContribution,
    titlebarContribution,
    headerContribution,
  ]
  refreshLoggingContributions = () => {
    for (const contribution of refreshable) contribution.Refresh()
  }
})
