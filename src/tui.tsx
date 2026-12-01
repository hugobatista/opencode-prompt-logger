/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { LogPanel } from "./tui-panel/panel"
import { PANEL_NAME } from "./view-model"

/**
 * TUI side of the plugin. The panel is a session panel, opened from the
 * command palette or `/prompt-log`; it reads the log through the server RPC,
 * so it works the same against a local or a remote server and never opens the
 * file itself.
 */
export default Plugin.define({
  id: "prompt-logger.tui",
  setup(ctx: Context) {
    const disposePanel = ctx.ui.slot({
      append: "session.panel",
      render: (input) => (input.name === PANEL_NAME ? <LogPanel ctx={ctx} panel={input} /> : null),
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
            description: "Inspect the assembled prompt and the raw request body",
            group: "Prompt logger",
            bind: false,
            palette: true,
            slash: { name: "prompt-log" },
            run: () => {
              if (ctx.ui.panel.current()?.name === PANEL_NAME) {
                ctx.ui.panel.close()
                return
              }
              if (!ctx.ui.panel.open(PANEL_NAME, { presentation: "fullscreen" })) {
                ctx.ui.toast.show({ message: "Open a session first, then run /prompt-log", variant: "warning" })
              }
            },
          },
        ],
      }
    })

    return () => {
      disposePanel()
    }
  },
})
