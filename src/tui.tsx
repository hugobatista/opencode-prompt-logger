/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { LogView } from "./tui-panel/panel"
import { promptLogApi } from "./rpc-client"
import { scopeLabel } from "./session-scope"
import { toggleSessionArmed } from "./session-scope-client"
import { errorMessage } from "./ui-support"
import { PANEL_NAME } from "./view-model"

const PAGE_NAME = "prompt-logger"

/**
 * TUI side of the plugin.
 *
 * - In a session, `/prompt-log` or the palette command opens the session panel.
 * - From Home, the same command opens the global page: all sessions, plus the
 *   settings dialog. Logging can therefore be turned on before any session
 *   exists, which is the whole point of a troubleshooting logger.
 *
 * Both views read the log through the server RPC, so they work against a local
 * or a remote server and never open the file themselves.
 */
export default Plugin.define({
  id: "prompt-logger.tui",
  setup(ctx: Context) {
    const disposePage = ctx.ui.router.register({
      name: PAGE_NAME,
      render: (input) => (
        <LogView
          ctx={ctx}
          initialScope="all"
          openSettings={input.data?.settings === true}
          width={ctx.renderer.width}
          close={() => ctx.ui.router.navigate({ type: "home" })}
        />
      ),
    })

    const disposePanel = ctx.ui.slot({
      append: "session.panel",
      render: (input) =>
        input.name === PANEL_NAME ? (
          <LogView
            ctx={ctx}
            sessionID={input.sessionID}
            width={input.width}
            close={() => input.close()}
          />
        ) : null,
    })

    ctx.keymap.layer(() => {
      // The explicit block body avoids the TSX parser ambiguity between a
      // parenthesized object literal and arrow parameters.
      return {
        mode: "global",
        commands: [
          {
            id: "prompt-logger.open",
            title: "Prompt log",
            description: "Inspect the assembled prompt and, when enabled, the raw request body",
            group: "Prompt logger",
            bind: false,
            palette: true,
            slash: { name: "prompt-log" },
            run: () => {
              if (ctx.ui.panel.current()?.name === PANEL_NAME) {
                ctx.ui.panel.close()
                return
              }
              // A session panel is the most contextual view; from Home there
              // is no session to attach it to, so open the global page instead.
              if (!ctx.ui.panel.open(PANEL_NAME, { presentation: "fullscreen" })) {
                ctx.ui.router.navigate({ type: "plugin", name: PAGE_NAME })
              }
            },
          },
          {
            id: "prompt-logger.settings",
            title: "Prompt logger settings",
            description: "Configure logging and maintain the prompt log without a session",
            group: "Prompt logger",
            bind: false,
            palette: true,
            run: () => {
              ctx.ui.router.navigate({ type: "plugin", name: PAGE_NAME, data: { settings: true } })
            },
          },
          {
            id: "prompt-logger.only",
            title: "Log only this session",
            description: "Record model requests for the current session and pause the others",
            group: "Prompt logger",
            bind: false,
            palette: true,
            slash: { name: "prompt-log-only" },
            run: async () => {
              const route = ctx.ui.router.current()
              if (route.type !== "session") {
                ctx.ui.toast.show({ message: "open a session to log only that session", variant: "info" })
                return
              }
              try {
                const result = await toggleSessionArmed(
                  promptLogApi(ctx.client, ctx.location),
                  route.sessionID,
                )
                ctx.ui.toast.show({
                  message: `logging: ${scopeLabel(result.sessionScope, result.effective.enabled, route.sessionID)}`,
                  variant: "success",
                })
              } catch (cause) {
                ctx.ui.toast.show({ message: errorMessage(cause), variant: "warning" })
              }
            },
          },
        ],
      }
    })

    return () => {
      disposePage()
      disposePanel()
    }
  },
})
