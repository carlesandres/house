import type { ReactNode } from "react"

import { Demo } from "@/components/demo"
import { InstallCommand } from "@/components/install-command"
import { ThemeToggle } from "@/components/theme-toggle"
import { Kbd, KbdGroup } from "@/components/ui/kbd"
import {
	CHANGELOG_URL,
	FEATURES,
	FONT_LICENSE_URL,
	FONT_URL,
	KEYS,
	keyLabel,
	LICENSE_URL,
	README_URL,
	NPM_URL,
	REPO_URL,
	REQUIREMENTS,
	TAGLINE,
	USAGE,
} from "@/content/site"

/** The page's width: 1000 pixels for the demo, and its border. */
const WIDTH = "mx-auto max-w-[1034px] px-4"

export default function Page() {
	return (
		<>
			<a
				href="#main"
				className="sr-only bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-10"
			>
				Skip to the content
			</a>

			<header className="border-b bg-card">
				<div className={`${WIDTH} flex h-11 items-center gap-3 text-sm`}>
					<span translate="no" className="text-foreground">
						<span aria-hidden="true">⌂ </span>house
					</span>
					<nav aria-label="Project" className="flex items-center text-muted-foreground">
						<span aria-hidden="true">·</span>
						<a href={REPO_URL} className="px-2 py-1 hover:text-foreground">
							GitHub
						</a>
						<span aria-hidden="true">·</span>
						<a href={NPM_URL} className="px-2 py-1 hover:text-foreground">
							npm
						</a>
					</nav>
					<div className="ml-auto">
						<ThemeToggle />
					</div>
				</div>
			</header>

			<main id="main" tabIndex={-1} className={`${WIDTH} pb-16 outline-none`}>
				<section aria-labelledby="intro" className="pt-8 pb-6 sm:pt-10">
					<h1
						id="intro"
						translate="no"
						className="text-xl font-bold text-heading underline decoration-2 underline-offset-[6px] sm:text-2xl"
					>
						house
					</h1>
					<p className="mt-4 max-w-[52ch] text-xl leading-snug text-balance sm:text-[1.6rem] lg:text-[2.2rem]">
						{TAGLINE}
					</p>
					<div className="mt-6 grid items-end gap-x-6 gap-y-2 md:grid-cols-[minmax(0,32rem)_1fr]">
						<InstallCommand />
						<p className="text-sm text-muted-foreground">{REQUIREMENTS}</p>
					</div>
				</section>

				<section aria-label="Demo">
					<Demo />
				</section>

				<Section id="features" title="What it does">
					<dl className="grid gap-x-12 gap-y-7 lg:grid-cols-2">
						{FEATURES.map((feature) => (
							<div key={feature.title}>
								<dt className="font-bold">{feature.title}</dt>
								<dd className="mt-1">
									<Inline text={feature.text} />
								</dd>
							</div>
						))}
					</dl>
				</Section>

				<Section id="start" title="Getting started">
					<div className="grid items-start gap-x-12 gap-y-10 lg:grid-cols-2">
						<div>
							<h3 id="keys" className="pb-2 font-bold text-muted-foreground">
								Keys
							</h3>
							<table aria-labelledby="keys" className="w-full border-collapse text-left">
								<thead className="sr-only">
									<tr>
										<th scope="col">Keys</th>
										<th scope="col">Action</th>
									</tr>
								</thead>
								<tbody>
									{KEYS.map((entry) => (
										<tr key={entry.binding} className="align-top">
											<td className="w-[12ch] py-1 pr-4 whitespace-nowrap">
												<KbdGroup>
													{entry.keys.map((key, index) => (
														<span key={key} className="inline-flex items-center gap-1">
															{index > 0 && (
																<>
																	<span className="text-muted-foreground" aria-hidden="true">
																		/
																	</span>
																	<span className="sr-only">or</span>
																</>
															)}
															<Kbd>{keyLabel(key)}</Kbd>
														</span>
													))}
												</KbdGroup>
											</td>
											<td className="py-1">{entry.action}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>

						<div>
							<h3 className="pb-2 font-bold text-muted-foreground">Commands</h3>
							<ul className="flex flex-col gap-3">
								{USAGE.map((usage) => (
									<li key={usage.command}>
										<pre className="overflow-x-auto border-l-2 border-mark bg-card px-3 py-1 text-code">
											<code translate="no">{usage.command}</code>
										</pre>
										<p className="mt-0.5 pl-3.5 text-sm text-muted-foreground">
											<Inline text={usage.text} />
										</p>
									</li>
								))}
							</ul>
						</div>
					</div>
					<p className="mt-8">
						In house, <Kbd>?</Kbd> lists every action. Every key, option and the config file are in
						the <TextLink href={README_URL}>README</TextLink>.
					</p>
				</Section>
			</main>

			<footer className="border-t bg-card">
				<div className={`${WIDTH} flex flex-col gap-1 py-4 text-sm text-muted-foreground`}>
					<ul className="flex flex-wrap gap-x-5 gap-y-1">
						<li>
							<TextLink href={REPO_URL}>Source and issues</TextLink>
						</li>
						<li>
							<TextLink href={NPM_URL}>npm package</TextLink>
						</li>
						<li>
							<TextLink href={CHANGELOG_URL}>Changelog</TextLink>
						</li>
						<li>
							<TextLink href={LICENSE_URL}>MIT licence</TextLink>
						</li>
					</ul>
					<p>
						Set in <TextLink href={FONT_URL}>OpenMono</TextLink>, under the{" "}
						<TextLink href={FONT_LICENSE_URL}>SIL Open Font License</TextLink>
					</p>
				</div>
			</footer>
		</>
	)
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
	return (
		<section aria-labelledby={id} className="pt-14">
			<h2 id={id} className="mb-5 text-lg font-bold text-heading">
				{title}
			</h2>
			{children}
		</section>
	)
}

function TextLink({ href, children }: { href: string; children: ReactNode }) {
	return (
		<a href={href} className="text-link underline underline-offset-4 hover:no-underline">
			{children}
		</a>
	)
}

/** Text from content/site.ts, with `backticked` parts shown as code. */
function Inline({ text }: { text: string }) {
	return text.split("`").map((part, index) =>
		index % 2 === 1 ? (
			<code key={index} translate="no" className="bg-muted px-1 text-code">
				{part}
			</code>
		) : (
			part
		),
	)
}
