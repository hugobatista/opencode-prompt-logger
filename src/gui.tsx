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
          {
            id: "enabled",
            title: "Log model requests",
            description: "Record one assembled request per model call",
            keywords: "prompt logging enabled disable",
          },
          {
            id: "http",
            title: "Log HTTP bodies",
            description: "Capture the raw request bytes sent to the provider",
            keywords: "http body request gzip provider",
          },
          {
            id: "mode",
            title: "Capture mode",
            description: "Assembled request, HTTP body, or both",
            keywords: "mode body assembled",
          },
          {
            id: "rotate",
            title: "Retention budget",
            description: "Total disk budget; oldest sessions are removed first",
            keywords: "retention budget rotate bytes size storage age sessions",
          },
          {
            id: "retention-age",
            title: "Retention age",
            description: "Maximum age of a session before retention removes it",
            keywords: "retention age days expiry",
          },
          {
            id: "retention-sessions",
            title: "Retention session count",
            description: "Maximum number of sessions kept",
            keywords: "retention sessions count limit",
          },
          {
            id: "path",
            title: "Storage directory",
            description: "Where the per-session store lives",
            keywords: "file path location directory",
          },
          {
            id: "size",
            title: "Storage size",
            description: "Bytes used by every session and body blob",
            keywords: "size disk usage bytes",
          },
          {
            id: "index",
            title: "Request index",
            description: "Indexed model requests and scan state",
            keywords: "index requests records scan",
          },
          {
            id: "maintenance",
            title: "Delete and truncate actions",
            description: "Whether destructive actions are allowed",
            keywords: "maintenance read-only delete",
          },
          {
            id: "reset",
            title: "Reset runtime settings",
            description: "Return to the values in opencode.json(c)",
            keywords: "reset overrides config",
          },
          {
            id: "truncate-all",
            title: "Delete all session logs",
            description: "Remove every session and body blob",
            keywords: "delete clear all sessions",
          },
        ]
      },
      render: () => <LogSettings />,
    })
  },
})
