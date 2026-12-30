/**
 * What the earlier, VHS-based demo video shows: the takes that dev/record-demo.ts records with
 * VHS, and how dev/demo-compose.ts cuts them into one video with headlines. Samples come from
 * recordings/samples/.
 */

/** The terminal: large enough that the video can zoom in about two times and stay sharp. */
export const TERMINAL = { columns: 112, rows: 32, fontSize: 40, framerate: 30 } as const

/** Something the tape cannot do itself, run by dev/demo-pty.ts when the tape types Ctrl+]. */
export type Cue =
	/** A left-button drag between two cells, 1-based, taking `ms`. */
	| {
			readonly kind: "drag"
			readonly from: readonly [number, number]
			readonly to: readonly [number, number]
			readonly ms: number
	  }
	/** Another program replacing text in a sample, relative to the notes folder. */
	| {
			readonly kind: "edit"
			readonly path: string
			readonly find: string
			readonly replace: string
	  }

export interface Take {
	readonly name: string
	/** Arguments for `house`, which starts while the recording is hidden. */
	readonly args: readonly string[]
	/** Text on screen once house is ready; the recording starts then. */
	readonly ready: string
	/** VHS commands, recorded. */
	readonly tape: readonly string[]
	readonly cues?: readonly Cue[]
}

/** Each sample's age in days; 0 is today. Within a day, files listed first are newer. */
export const SAMPLE_AGES: Readonly<Record<string, number>> = {
	"journal/sunday-brew.md": 0,
	"recipes/pour-over.md": 0,
	"README.md": 0,
	"recipes/aeropress.md": 1,
	"reference/grind-size.md": 1,
	"recipes/cold-brew.md": 3,
	"journal/new-grinder.md": 3,
	"reference/water.md": 20,
	"journal/old-grinder.md": 40,
}

export const TAKES: readonly Take[] = [
	{
		name: "browse",
		args: [],
		ready: "Sunday brew",
		tape: [
			"Sleep 2500ms",
			'Type "o"',
			"Sleep 2s",
			'Type "/"',
			"Sleep 400ms",
			'Type@140ms "pour"',
			"Sleep 1200ms",
			"Enter",
			"Wait+Screen /once the water is hot/",
			// With the reader focused, so its headings are not dimmed.
			"Screenshot still.png",
			"Sleep 1s",
			"Down@90ms 13",
			"Sleep 1500ms",
			"Down@90ms 6",
			"Sleep 1s",
			"Ctrl+]",
			// Only a copy to this machine's clipboard says so; over ssh, house says something else.
			"Wait+Screen /copied the selection/",
			"Sleep 2500ms",
		],
		// Over the code block, which the reader shows at the bottom of the file.
		cues: [{ kind: "drag", from: [2, 18], to: [3, 21], ms: 900 }],
	},
	{
		name: "reload",
		args: ["open", "journal/sunday-brew.md", "--sidebar"],
		ready: "Sunday brew",
		tape: [
			"Sleep 1200ms",
			"Ctrl+]",
			"Wait+Screen /changed on disk/",
			"Sleep 1600ms",
			'Type "r"',
			"Wait+Screen /reloaded/",
			"Sleep 1500ms",
		],
		cues: [
			{
				kind: "edit",
				path: "journal/sunday-brew.md",
				find: "- [ ] Bloom for 40 seconds",
				replace: "- [x] Bloom for 40 seconds",
			},
		],
	},
	{
		name: "trash",
		args: [],
		ready: "Sunday brew",
		tape: [
			"Sleep 600ms",
			'Type "G"',
			"Sleep 900ms",
			'Type "D"',
			"Wait+Screen /Move to trash/",
			"Sleep 1400ms",
			'Type "y"',
			"Wait+Screen /moved .* to the trash/",
			"Sleep 1600ms",
		],
	},
	{
		name: "palette",
		args: ["open", "README.md", "--sidebar"],
		ready: "Most used",
		tape: [
			"Sleep 500ms",
			'Type "?"',
			"Wait+Screen /esc close/",
			"Sleep 900ms",
			'Type@120ms "theme"',
			"Sleep 900ms",
			"Down",
			"Sleep 700ms",
			"Up",
			"Sleep 900ms",
			"Escape",
			"Sleep 500ms",
		],
	},
	{
		name: "themes",
		args: ["open", "README.md", "--sidebar"],
		ready: "Most used",
		tape: [
			"Sleep 800ms",
			'Type "t"',
			"Sleep 900ms",
			'Type "t"',
			"Sleep 800ms",
			'Type "t"',
			"Sleep 700ms",
			'Type "t"',
			"Sleep 700ms",
			'Type "t"',
			"Sleep 900ms",
		],
	},
]

/** A headline over the footage, on a panel of its own. */
export interface Caption {
	/** A feature's name, two to four words. */
	readonly text: string
	/** The key that does it, shown beside the headline as house names it. */
	readonly key?: string
	/** The panel's top corner, as a fraction of the video's size: the left corner, or the right. */
	readonly x: number
	readonly y: number
	readonly anchor?: "left" | "right"
}

/** Where the camera looks, at a time in the shot: the point of the footage at the centre. */
export interface CameraKey {
	readonly t: number
	readonly zoom: number
	/** Fractions of the footage's width and height. */
	readonly x: number
	readonly y: number
}

/** The drawn mouse pointer at a time in the shot, on a terminal cell; down from then on. */
export interface PointerKey {
	readonly t: number
	readonly col: number
	readonly row: number
	readonly down?: boolean
}

export interface Shot {
	/** A take's name, "preview" for the browser preview, or "card" for the closing card. */
	readonly take: string
	/** Seconds of the take; for the preview and the card, only their difference counts. */
	readonly from: number
	readonly to: number
	readonly speed?: number
	readonly caption?: Caption
	readonly camera?: readonly CameraKey[]
	readonly pointer?: readonly PointerKey[]
	/** Follows the previous shot without a transition: the same take, picked up where it ended. */
	readonly continues?: boolean
}

const SIDEBAR = { x: 0.1, y: 0.37 }
const FORMATTED: Caption = { text: "Formatted, not raw", x: 0.96, y: 0.06, anchor: "right" }
// Above the code block that the drag selects, beside the short line there.
const COPY: Caption = { text: "Copy with a drag", x: 0.95, y: 0.11, anchor: "right" }
const PALETTE: Caption = { text: "Command palette", key: "?", x: 0.96, y: 0.1, anchor: "right" }

export const SHOTS: readonly Shot[] = [
	{
		take: "themes",
		from: 0.5,
		to: 4.6,
		// Under the table, which ends higher up.
		caption: { text: "30+ themes", key: "t", x: 0.24, y: 0.81 },
		// The whole app, whose colours all change.
		camera: [{ t: 0, zoom: 1, x: 0.5, y: 0.5 }],
	},
	{
		take: "browse",
		from: 0.4,
		to: 2.45,
		// Under the reader's text, which ends higher up.
		caption: { text: "Sorted by date", x: 0.95, y: 0.74, anchor: "right" },
		camera: [
			{ t: 0, zoom: 1.1, x: 0.3, y: 0.4 },
			{ t: 0.8, zoom: 1.35, ...SIDEBAR },
		],
	},
	{
		take: "browse",
		from: 2.45,
		to: 4.3,
		continues: true,
		caption: { text: "Or as a tree", key: "o", x: 0.95, y: 0.74, anchor: "right" },
		camera: [{ t: 0, zoom: 1.35, ...SIDEBAR }],
	},
	{
		take: "browse",
		from: 4.3,
		to: 6.4,
		continues: true,
		// Over the sidebar, below the files that match.
		caption: { text: "Find it fast", key: "/", x: 0.04, y: 0.6 },
		camera: [
			{ t: 0, zoom: 1.35, ...SIDEBAR },
			{ t: 1, zoom: 2.1, x: 0.1, y: 0.1 },
		],
	},
	{
		take: "browse",
		from: 6.4,
		to: 7.5,
		speed: 0.6,
		continues: true,
		caption: FORMATTED,
		camera: [
			{ t: 0, zoom: 2.1, x: 0.1, y: 0.1 },
			{ t: 0.7, zoom: 1, x: 0.5, y: 0.5 },
		],
	},
	// house scrolls through the table in a burst: slowed down, so the eye can follow, and with no
	// headline, which the table would pass under.
	{
		take: "browse",
		from: 7.5,
		to: 8.3,
		speed: 0.5,
		continues: true,
		camera: [
			{ t: 0, zoom: 1, x: 0.5, y: 0.5 },
			{ t: 1.6, zoom: 1.06, x: 0.5, y: 0.5 },
		],
	},
	{
		take: "browse",
		from: 8.3,
		to: 9.3,
		continues: true,
		camera: [
			{ t: 0, zoom: 1.06, x: 0.5, y: 0.5 },
			{ t: 1, zoom: 1.6, x: 0.3, y: 0.75 },
		],
	},
	// The screen does not change between the two, so the cut does not show.
	{
		take: "browse",
		from: 11.07,
		to: 13.7,
		continues: true,
		caption: COPY,
		camera: [{ t: 0, zoom: 1.6, x: 0.3, y: 0.75 }],
		pointer: [
			{ t: 0, col: 16, row: 14 },
			{ t: 0.4, col: 2, row: 18 },
			{ t: 0.45, col: 2, row: 18, down: true },
			{ t: 1.35, col: 3, row: 21, down: true },
			{ t: 1.47, col: 3, row: 21 },
			{ t: 2.6, col: 9, row: 24 },
		],
	},
	{
		take: "reload",
		from: 0.8,
		to: 3.9,
		// The checklist and the footer's notice in one frame, the headline in the empty space between.
		caption: { text: "Reload in place", key: "r", x: 0.95, y: 0.5, anchor: "right" },
		camera: [
			{ t: 0, zoom: 1.3, x: 0.385, y: 0.62 },
			{ t: 2.2, zoom: 1.3, x: 0.385, y: 0.62 },
			{ t: 2.8, zoom: 1.5, x: 0.4, y: 0.38 },
		],
	},
	{
		take: "trash",
		from: 0.3,
		to: 4.4,
		speed: 1.15,
		caption: { text: "Tidy up safely", key: "D", x: 0.95, y: 0.2, anchor: "right" },
		camera: [
			{ t: 0, zoom: 1.25, x: 0.3, y: 0.45 },
			{ t: 0.9, zoom: 1.25, x: 0.3, y: 0.45 },
			{ t: 1.4, zoom: 1.7, x: 0.5, y: 0.52 },
			{ t: 2.3, zoom: 1.7, x: 0.5, y: 0.52 },
			{ t: 2.7, zoom: 1.25, x: 0.3, y: 0.7 },
		],
	},
	// The whole list first, with no headline, which would cover it; then the query narrows it.
	{
		take: "palette",
		from: 0.3,
		to: 1.4,
		camera: [
			{ t: 0, zoom: 1, x: 0.5, y: 0.5 },
			{ t: 1.1, zoom: 1.15, x: 0.47, y: 0.45 },
		],
	},
	{
		take: "palette",
		from: 1.4,
		to: 4.4,
		continues: true,
		caption: PALETTE,
		camera: [
			{ t: 0, zoom: 1.15, x: 0.47, y: 0.45 },
			{ t: 0.9, zoom: 1.6, x: 0.47, y: 0.37 },
		],
	},
	{
		take: "preview",
		from: 0,
		to: 4,
		// In the empty space right of the text column.
		caption: { text: "Browser preview", key: "O", x: 0.96, y: 0.62, anchor: "right" },
		camera: [
			{ t: 0, zoom: 1.3, x: 0.42, y: 0 },
			{ t: 0.5, zoom: 1.3, x: 0.42, y: 0 },
			{ t: 3.8, zoom: 1.3, x: 0.42, y: 0.62 },
		],
	},
	{ take: "card", from: 0, to: 3 },
]

/** The poster, which is also the picture for shared links: seconds into the video. */
export const POSTER_AT = 16.2
