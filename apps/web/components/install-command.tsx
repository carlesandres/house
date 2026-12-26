"use client"

import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { INSTALL, type PackageManager } from "@/content/site"

// One box for both install commands. The npm or Bun choice is a pair of radio buttons, and CSS shows
// the command of the checked one, so choosing works with the keyboard and without JavaScript. The
// copy button needs JavaScript, so it appears once the page has hydrated; it copies whichever
// command is chosen at that moment. The button's own text says when it copied; a failure shows a
// line under the command until the next copy or choice.

type Status = "idle" | "copied" | "failed"

const MESSAGES: Record<Status, string> = {
	idle: "",
	copied: "Copied",
	failed: "Copy failed: select the text instead",
}

const LABELS: Record<PackageManager, string> = { npm: "npm", bun: "Bun" }

const MANAGERS = Object.keys(INSTALL) as PackageManager[]

export function InstallCommand() {
	const [status, setStatus] = useState<Status>("idle")
	const [hydrated, setHydrated] = useState(false)
	const form = useRef<HTMLFieldSetElement>(null)
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
	useEffect(() => {
		setHydrated(true)
		return () => clearTimeout(timer.current)
	}, [])

	const copy = async () => {
		clearTimeout(timer.current)
		setStatus("idle")
		const chosen = form.current?.querySelector<HTMLInputElement>("input:checked")?.value
		try {
			await navigator.clipboard.writeText(INSTALL[(chosen as PackageManager) ?? "npm"])
			setStatus("copied")
			timer.current = setTimeout(() => setStatus("idle"), 2500)
		} catch {
			setStatus("failed")
		}
	}

	return (
		<fieldset ref={form} className="group/install min-w-0 border border-border bg-card">
			<legend className="sr-only">Install with</legend>
			<div className="flex items-center gap-1 border-b border-border px-1.5 py-1 text-sm">
				<span aria-hidden="true" className="px-1.5 text-muted-foreground">
					install with
				</span>
				{MANAGERS.map((manager) => (
					<label
						key={manager}
						className="cursor-pointer rounded-sm px-2 py-0.5 text-muted-foreground hover:text-foreground has-checked:bg-accent has-checked:text-accent-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
					>
						<input
							type="radio"
							name="package-manager"
							value={manager}
							defaultChecked={manager === "npm"}
							onChange={() => setStatus("idle")}
							className="sr-only"
						/>
						{LABELS[manager]}
					</label>
				))}
			</div>
			<div className="flex items-stretch">
				<pre className="min-w-0 flex-1 px-3 py-2.5 whitespace-pre-wrap text-code">
					<code translate="no">
						<span aria-hidden="true" className="text-muted-foreground select-none">
							${" "}
						</span>
						<span className="group-has-[[value=bun]:checked]/install:hidden">{INSTALL.npm}</span>
						<span className="hidden group-has-[[value=bun]:checked]/install:inline">
							{INSTALL.bun}
						</span>
					</code>
				</pre>
				<div className="flex w-[9ch] shrink-0 items-center justify-center border-l border-border">
					{hydrated && (
						<Button variant="ghost" size="sm" onClick={copy} aria-label="Copy the install command">
							{status === "copied" ? "copied" : "copy"}
						</Button>
					)}
				</div>
			</div>
			{/* One live region for both messages, so each is announced once; only the failure shows. */}
			<p
				role="status"
				className={
					status === "failed"
						? "border-t border-border bg-background px-3 py-1.5 text-sm text-destructive"
						: "sr-only"
				}
			>
				{MESSAGES[status]}
			</p>
		</fieldset>
	)
}
