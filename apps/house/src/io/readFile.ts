import { readFile } from "node:fs/promises"
import { Data, Effect } from "effect"

export class FileReadError extends Data.TaggedError("FileReadError")<{
	readonly path: string
	readonly cause: unknown
}> {}

/** Read a UTF-8 text file. Errors as `FileReadError`. */
export const readFileText = (path: string): Effect.Effect<string, FileReadError> =>
	Effect.tryPromise({
		try: () => readFile(path, "utf8"),
		catch: (cause) => new FileReadError({ path, cause }),
	})

const MISSING_FILE_CODES = new Set(["ENOENT", "ENOTDIR"])
const errorCode = (value: unknown): unknown =>
	typeof value === "object" && value !== null ? (value as { code?: unknown }).code : undefined

/** True when a read failed because nothing is at the path any more (deleted or moved). */
export const isMissingFileError = (error: unknown): boolean =>
	MISSING_FILE_CODES.has(errorCode(error) as string) ||
	(error instanceof FileReadError && MISSING_FILE_CODES.has(errorCode(error.cause) as string))
