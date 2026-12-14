/**
 * A stand-in for registry.npmjs.org, for tests that install the real house packages.
 *
 * It has two parts, both on 127.0.0.1: an HTTPS server that answers as the registry, with a
 * certificate signed by an authority created for this run, and a proxy that connects
 * `registry.npmjs.org:443` to that server and refuses every other address. A program uses them
 * when it runs with `FakeNpmRegistry.env`, so neither house nor the install tools need a test
 * setting.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { connect, type AddressInfo, type Socket } from "node:net"
import { basename, resolve } from "node:path"

const REGISTRY_HOST = "registry.npmjs.org"

export interface FakePackage {
	readonly manifest: { readonly name: string; readonly version: string }
	/** Path of the packed package. Without one, only the metadata is served. */
	readonly tarball?: string
}

/** What goes wrong. Set a field to break the registry, and remove it to repair it. */
export interface RegistryFaults {
	/** Drop every connection, as if the network were down. */
	offline?: boolean
	/** Called before each answer; return a response to send that one instead. */
	intercept?: (method: string, path: string) => Promise<Response | undefined>
}

export interface FakeNpmRegistry {
	/** Send a program to this registry, and to nothing else, by adding these to its environment. */
	readonly env: Readonly<Record<string, string>>
	/** Requests answered, addresses refused and connections that failed, oldest first. */
	readonly log: readonly string[]
	readonly faults: RegistryFaults
	/** Serves the packages and makes their version the latest one. */
	readonly publish: (packages: readonly FakePackage[]) => Promise<void>
	readonly close: () => Promise<void>
}

const openssl = async (cwd: string, args: string): Promise<void> => {
	const child = Bun.spawn(["openssl", ...args.split(" ")], {
		cwd,
		stdout: "ignore",
		stderr: "pipe",
	})
	const stderr = await new Response(child.stderr).text()
	if ((await child.exited) !== 0) throw new Error(`openssl ${args} failed:\n${stderr}`)
}

/** Creates an authority and a registry certificate it signed, both valid for one day. */
const createCertificates = async (directory: string): Promise<void> => {
	await mkdir(directory, { mode: 0o700 })
	const config = (commonName: string, extensions: readonly string[]): string =>
		[
			"[req]",
			"prompt = no",
			"distinguished_name = name",
			"x509_extensions = extensions",
			"[name]",
			`CN = ${commonName}`,
			"[extensions]",
			"subjectKeyIdentifier = hash",
			...extensions,
			"",
		].join("\n")
	await writeFile(
		resolve(directory, "ca.cnf"),
		config("house upgrade smoke test authority", [
			"basicConstraints = critical, CA:TRUE",
			"keyUsage = critical, keyCertSign",
		]),
	)
	await writeFile(
		resolve(directory, "server.cnf"),
		config(REGISTRY_HOST, [
			"authorityKeyIdentifier = keyid",
			"basicConstraints = critical, CA:FALSE",
			"keyUsage = critical, digitalSignature, keyEncipherment",
			"extendedKeyUsage = serverAuth",
			`subjectAltName = DNS:${REGISTRY_HOST}`,
		]),
	)
	await openssl(
		directory,
		"req -x509 -newkey rsa:2048 -nodes -days 1 -config ca.cnf -keyout ca.key -out ca.crt",
	)
	await openssl(
		directory,
		"req -new -newkey rsa:2048 -nodes -config server.cnf -keyout server.key -out server.csr",
	)
	await openssl(
		directory,
		"x509 -req -in server.csr -CA ca.crt -CAkey ca.key -set_serial 2 -days 1 " +
			"-extfile server.cnf -extensions extensions -out server.crt",
	)
}

/** Starts a registry with no packages. `directory` must not exist; it receives the certificates. */
export const startFakeNpmRegistry = async (directory: string): Promise<FakeNpmRegistry> => {
	await createCertificates(directory)

	const log: string[] = []
	const faults: RegistryFaults = {}
	const latest = new Map<string, string>()
	const versions = new Map<string, Record<string, unknown>>()
	const tarballs = new Map<string, string>()

	const answer = (path: string): Response => {
		const tarball = tarballs.get(path)
		if (tarball !== undefined) return new Response(Bun.file(tarball))

		const wantsLatest = path.endsWith("/latest")
		const name = path.slice(1, wantsLatest ? -"/latest".length : undefined)
		const version = latest.get(name)
		const published = versions.get(name)
		if (version === undefined || published === undefined) {
			return Response.json({ error: "Not found" }, { status: 404 })
		}
		return Response.json(
			wantsLatest
				? published[version]
				: { name, "dist-tags": { latest: version }, versions: published },
			// As the real registry does: an install tool may then miss a version newer than its cache.
			{ headers: { "cache-control": "public, max-age=300" } },
		)
	}

	const registry = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		// An intercepted answer may wait for as long as the test needs.
		idleTimeout: 0,
		tls: {
			cert: await readFile(resolve(directory, "server.crt"), "utf8"),
			key: await readFile(resolve(directory, "server.key"), "utf8"),
		},
		fetch: async (request) => {
			const path = decodeURIComponent(new URL(request.url).pathname)
			const response = (await faults.intercept?.(request.method, path)) ?? answer(path)
			log.push(`${request.method} ${path} -> ${response.status}`)
			return response
		},
	})

	const sockets = new Set<Socket>()
	const track = (socket: Socket): void => {
		sockets.add(socket)
		socket.on("close", () => sockets.delete(socket))
	}
	const refuse = (address: string): void => {
		log.push(`refused ${address}`)
	}
	const proxy = createServer((request, response) => {
		refuse(request.url ?? "unknown address")
		response.writeHead(403).end()
	})
	proxy.on("connect", (request, client: Socket, head: Buffer) => {
		track(client)
		client.on("error", (error) => {
			log.push(`connection from the client failed: ${error.message}`)
			client.destroy()
		})
		if (faults.offline) {
			log.push(`dropped ${request.url}`)
			client.destroy()
			return
		}
		if (request.url !== `${REGISTRY_HOST}:443`) {
			refuse(request.url ?? "unknown address")
			client.end("HTTP/1.1 403 Forbidden\r\n\r\n")
			return
		}
		const upstream = connect(registry.port!, "127.0.0.1", () => {
			client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
			if (head.length > 0) upstream.write(head)
			client.pipe(upstream).pipe(client)
		})
		track(upstream)
		upstream.on("error", (error) => {
			log.push(`connection to the registry failed: ${error.message}`)
			client.destroy()
		})
		client.on("close", () => upstream.destroy())
	})
	await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done))
	const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`

	return {
		env: {
			HTTP_PROXY: proxyUrl,
			HTTPS_PROXY: proxyUrl,
			NODE_EXTRA_CA_CERTS: resolve(directory, "ca.crt"),
		},
		log,
		faults,
		publish: async (packages) => {
			for (const { manifest, tarball } of packages) {
				const { name, version } = manifest
				const path = `/${name}/-/${basename(name)}-${version}.tgz`
				let integrity: string | undefined
				if (tarball !== undefined) {
					const digest = new Bun.CryptoHasher("sha512").update(await readFile(tarball))
					integrity = `sha512-${digest.digest("base64")}`
					tarballs.set(path, tarball)
				}
				const dist = { tarball: `https://${REGISTRY_HOST}${path}`, integrity }
				versions.set(name, { ...versions.get(name), [version]: { ...manifest, dist } })
				latest.set(name, version)
			}
		},
		close: async () => {
			for (const socket of sockets) socket.destroy()
			await new Promise((done) => proxy.close(done))
			await registry.stop(true)
		},
	}
}
