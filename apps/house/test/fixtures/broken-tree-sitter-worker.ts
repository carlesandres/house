/**
 * Stand-in for OpenTUI's Tree-sitter worker on a broken install. It answers the client's INIT
 * message with an error, as the real worker does when `tree-sitter.wasm` cannot load
 * (opentui#1201), so the client's real failure path runs. Point a `TreeSitterClient` at it with
 * `workerPath`, or a whole house process with `OTUI_TREE_SITTER_WORKER_PATH`.
 */
declare const self: Worker

self.onmessage = (event: MessageEvent<{ readonly type: string }>) => {
	if (event.data.type === "INIT") {
		self.postMessage({ type: "INIT_RESPONSE", error: "simulated broken install: tree-sitter.wasm did not load" })
	}
}
