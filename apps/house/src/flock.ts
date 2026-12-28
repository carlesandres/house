import { dlopen } from "bun:ffi"

export const LOCK_EX = 2
export const LOCK_NB = 4

/** Calls flock(2) on an open file or folder. Returns 0 when the lock is taken. */
export const flock = (descriptor: number, operation: number): number =>
	dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
		flock: { args: ["i32", "i32"], returns: "i32" },
	}).symbols.flock(descriptor, operation)
