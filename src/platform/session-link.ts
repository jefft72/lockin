import { BRIDGE_HEADER } from "../core/now-playing.ts";
import { parseRemoteEvent, type RemoteEvent, SESSION_PATH, type Status } from "../core/status.ts";

export interface SessionLink {
	/** Makes sure the server has this status. Cheap to call with one it already has. */
	publish(status: Status): void;
}

/**
 * Connects the page to the local server's session hub: the page's status goes
 * up, and commands from outside the page (the notch app) come down. On a host
 * with no hub the first request fails and the link stays quiet for good.
 */
export function linkSession(onCommand: (event: RemoteEvent) => void): SessionLink {
	let latest: string | undefined;
	let sent: string | undefined;
	let sending = false;
	let gone = false;

	// One request at a time, always carrying the newest status: two in flight
	// could land out of order and leave the server with the older one.
	async function flush(): Promise<void> {
		if (sending || gone) return;
		sending = true;
		while (!gone && latest !== undefined && latest !== sent) {
			const body = latest;
			try {
				const response = await fetch(SESSION_PATH, {
					method: "PUT",
					headers: { "Content-Type": "application/json", [BRIDGE_HEADER]: "1" },
					body,
					keepalive: true,
				});
				if (response.status === 404) gone = true;
				else if (response.ok) sent = body;
				else break;
			} catch {
				// The server is down or restarting. The stream below reconnects on
				// its own and asks for the status again when it does.
				break;
			}
		}
		sending = false;
	}

	let stream: EventSource;
	try {
		stream = new EventSource(`${SESSION_PATH}/events?role=page`);
	} catch {
		return { publish() {} };
	}
	stream.addEventListener("open", () => {
		// A server that just (re)started knows nothing: tell it again.
		sent = undefined;
		void flush();
	});
	stream.addEventListener("message", (message) => {
		let event: RemoteEvent | null = null;
		try {
			const parsed = JSON.parse(message.data);
			if (parsed?.type === "command") event = parseRemoteEvent(parsed.event);
		} catch {
			// Not ours to understand.
		}
		if (event) onCommand(event);
	});
	stream.addEventListener("error", () => {
		// The browser retries a dropped stream by itself. It gives up only when
		// the endpoint answers with something that is not a stream: no hub here.
		if (stream.readyState === EventSource.CLOSED) gone = true;
	});

	return {
		publish(status) {
			latest = JSON.stringify(status);
			void flush();
		},
	};
}
