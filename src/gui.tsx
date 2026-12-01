/** @jsxImportSource solid-js */
import {
  Command,
  MenuItem,
  Panel,
  Plugin,
  SettingsPage,
  Slot,
  Style,
  type Command as CommandItem,
  type MenuItem as MenuItemItem,
  type PanelTab,
} from "@opencode/plugin/gui"
import { LogHeaderButton } from "./gui/header"
import { LogPanel } from "./gui/panel"
import { LogSettings } from "./gui/settings"
import css from "./gui/log.css?inline"

/**
 * Desktop side of the plugin. The window has no filesystem access: every read
 * and every maintenance action goes through the server RPC. The panel is a
 * session side tab so a log can be inspected next to the session that produced
 * it; the settings page holds configuration, file health and maintenance.
 */
export default Plugin.define({
  setup(ctx) {
    ctx.add(Style, css)

    const logTab: PanelTab = {
      id: "log",
      get title() {
        return "Prompt log"
      },
      closable: "hover",
      fallback: true,
    }

    ctx.add(Panel, {
      id: "log",
      region: "side",
      width: 520,
      mobile: {
        get title() {
          return "Prompt log"
        },
        order: 55,
        kind: "tab",
        icon: "terminal",
        cached: true,
      },
      list: (input) => (input.open.includes("log") ? [logTab] : []),
      render: (props) => <LogPanel session={props.session} />,
    })

    ctx.add(
      MenuItem,
      (): MenuItemItem => ({
        menu: "session.panel",
        id: "log",
        title: "Prompt log",
        description: "Assembled prompt and request body",
        icon: "terminal",
        run: () => {
          const session = ctx.sessions.current()
          if (session === undefined) return
          ctx.layout.open(`${ctx.id}:log`, session, { tab: "select" })
        },
      }),
    )

    ctx.add(
      Command,
      (): CommandItem => ({
        id: "log",
        title: "Prompt log",
        description: "Inspect the assembled prompt and the raw request body",
        group: "Prompt logger",
        section: "session",
        slash: { name: "prompt-log" },
        run: () => {
          const session = ctx.sessions.current()
          if (session === undefined) {
            // The settings page is global: logging can be enabled before a
            // session exists, which is exactly when you need it.
            ctx.layout.settings("prompt-logger")
            return
          }
          ctx.layout.open(`${ctx.id}:log`, session, { tab: "select" })
        },
      }),
    )

    ctx.add(
      Command,
      (): CommandItem => ({
        id: "settings",
        title: "Prompt logger settings",
        description: "Configure logging and maintain the prompt log without a session",
        group: "Prompt logger",
        section: "general",
        run: () => ctx.layout.settings("prompt-logger"),
      }),
    )

    ctx.add(Slot, {
      at: "session.header",
      render: (input) => <LogHeaderButton session={input.session} />,
    })

    ctx.add(SettingsPage, {
      id: "prompt-logger",
      icon: "terminal",
      get title() {
        return "Prompt logger"
      },
      get entries() {
        return [
          { id: "enabled", title: "Log model requests", keywords: "prompt logging enabled" },
          { id: "http", title: "Log HTTP bodies", keywords: "http body request" },
          { id: "rotate", title: "Rotation point", keywords: "rotate bytes backup" },
          { id: "path", title: "Log path", keywords: "file location" },
          { id: "index", title: "Log index", keywords: "records entries" },
          { id: "truncate-current", title: "Truncate the current log", keywords: "delete clear" },
          { id: "truncate-backup", title: "Delete the rotated backup", keywords: "delete clear" },
          { id: "rotate-now", title: "Rotate now", keywords: "backup" },
        ]
      },
      render: () => <LogSettings />,
    })
  },
})
