/**
 * OpenCode entry point (Promise plugin API, see packages/plugin/src/README.md in OpenCode v2.7.0).
 *
 * NOTE: not executable in this repo — `@opencode/plugin` only resolves inside an OpenCode
 * checkout. Local verification runs `install.ts` against `test/fake-opencode.ts`.
 */

import { Plugin } from "@opencode/plugin"
import { installHarmes } from "./install.ts"
import type { HarmesPluginContext } from "./install.ts"

export default Plugin.define({
  id: "harmes.team",
  async setup(ctx) {
    const handle = await installHarmes(ctx as unknown as HarmesPluginContext)
    return () => handle.dispose()
  },
})
