import type { ReleaseTarget } from "./release-targets.ts"

const watcherGlobal = "__house_file_navigator_watcher_factory__"

/** Generates the only standalone entrypoint that knows about native packages. */
export const generateStandaloneHost = (target: ReleaseTarget): string => `
import { createWrapper } from "@parcel/watcher/wrapper"
import { lockNativeLibraries } from ${JSON.stringify("../../../src/native-library-lock.ts")}

// One launch at a time copies the watcher's library out of the binary (HOU-362).
const unlock = lockNativeLibraries()
const binding = await import(${JSON.stringify(target.parcelNativePackage)}).finally(unlock)

const wrapper = createWrapper(binding.default)
globalThis[${JSON.stringify(watcherGlobal)}] = () => ({
	subscribe: (directory, callback) => wrapper.subscribe(directory, callback),
})

await import(${JSON.stringify("../../../src/standalone.ts")})
`

export const standaloneWatcherGlobal = watcherGlobal
