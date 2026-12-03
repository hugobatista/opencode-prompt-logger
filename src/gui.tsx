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
import { promptLogApi } from "./rpc-client"
import { scopeLabel } from "./session-scope"
import { toggleSessionArmed } from "./session-scope-client"
import { errorMessage } from "./ui-support"

/**
 * Desktop side of the plugin. The window has no filesystem access: every read
 * and every maintenance action goes through the server RPC. The panel is a
 * session side tab so a log can be inspected next to the session that produced
 * it; the settings page holds the stored settings, file health and maintenance.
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

    ctx.add(
      Command,
      (): CommandItem => ({
        id: "log-only-session",
        title: "Log only this session",
        description: "Record model requests for this session and pause the others",
        group: "Prompt logger",
        section: "session",
        slash: { name: "prompt-log-only" },
        run: async () => {
          const session = ctx.sessions.current()
          if (session === undefined) {
            ctx.toast.show({ title: "Prompt logger", description: "Open a session first." })
            return
          }
          try {
            const result = await toggleSessionArmed(
              promptLogApi(session.server.client, { directory: session.directory }),
              session.id,
            )
            ctx.toast.show({
              title: "Prompt logger",
              description: `logging: ${scopeLabel(result.sessionScope, result.settings.enabled, session.id)}`,
              variant: "success",
            })
          } catch (cause) {
            ctx.toast.show({ title: "Prompt logger", description: errorMessage(cause), variant: "error" })
          }
        },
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
            id: "session-scope",
            title: "Session scope",
            description: "Record only selected sessions and pause the others",
            keywords: "session scope only selected logging pause",
          },
          {
            id: "http",
            title: "Log HTTP bodies",
            description: "Capture the raw request bytes sent to the provider (off by default)",
            keywords: "http body request gzip provider",
          },
          {
            id: "budget",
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
            id: "directory-setting",
            title: "Configured directory",
            description: "Storage root used after the next server start",
            keywords: "directory path storage restart apply",
          },
          {
            id: "size",
            title: "Storage size",
            description: "Bytes used by every session and body blob",
            keywords: "size disk usage bytes",
          },
          {
            id: "cache",
            title: "Request cache",
            description: "Cached requests and the last store scan",
            keywords: "index cache requests records scan",
          },
          {
            id: "maintenance",
            title: "Delete actions",
            description: "Whether destructive actions are allowed",
            keywords: "maintenance read-only delete",
          },
          {
            id: "reset",
            title: "Reset settings",
            description: "Restore the built-in defaults",
            keywords: "reset defaults",
          },
          {
            id: "delete-all",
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
