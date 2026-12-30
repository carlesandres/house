/**
 * The terminal interface reads keys from a terminal and draws on one. Started from a script, with
 * no terminal, it would wait for keys that never come and write control codes to a file or a pipe,
 * so house stops at once and says how to open the file in a pane instead.
 */

/** Which ends of the terminal interface are not a terminal. */
export type MissingTerminal = "input" | "output" | "both"

/**
 * Which ends of the terminal interface are not a terminal, or null when both are.
 *
 * Input and output are checked apart: reading Markdown from a pipe (HOU-23) will need only the
 * output to be a terminal, and can then drop the input check without touching the other.
 */
export const missingTerminal = (
	streams: { readonly input: boolean; readonly output: boolean } = {
		input: process.stdin.isTTY === true,
		output: process.stdout.isTTY === true,
	},
): MissingTerminal | null => {
	if (!streams.input && !streams.output) return "both"
	if (!streams.input) return "input"
	if (!streams.output) return "output"
	return null
}

/** `command` run in a new pane beside the current one, in Rex and in tmux. The tmux line names the
 *  current folder, so a relative path in `command` doesn't depend on where tmux starts a pane. */
export const paneCommands = (command: string): readonly string[] => [
	`rex split -- ${command}`,
	`tmux split-window -h -c "$PWD" ${command}`,
]

/** `word` as a shell reads it back: unchanged when it holds no special characters. */
const shellWord = (word: string): string =>
	/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`

const missingReason: Record<MissingTerminal, string> = {
	input: "its input is not a terminal",
	output: "its output is not a terminal",
	both: "neither its input nor its output is a terminal",
}

/** What house prints to stderr when the terminal interface has no terminal, for the command line
 *  `argv` (the words after `house`). */
export const noTerminalMessage = (argv: readonly string[], missing: MissingTerminal): string => {
	const command = ["house", ...argv.map(shellWord)].join(" ")
	return [
		`house: the terminal interface needs a terminal, and ${missingReason[missing]}.`,
		"Run the same command in a terminal, or open it in a new pane:",
		...paneCommands(command).map((line) => `  ${line}`),
	].join("\n")
}
