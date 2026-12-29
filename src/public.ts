import ip from "ipaddr.js";
import { Failure } from "./http.js";

export const publicOrigin = "https://xpathfeed.com";

function network(value: string) {
	const address = ip.process(value);
	return address.kind() === "ipv4"
		? address.toString()
		: address.toByteArray().slice(0, 8).join(".");
}

export function client(headers: Headers, trusted: boolean) {
	const raw = trusted ? headers.get("cf-connecting-ip") : null;
	if (raw && !raw.includes("%") && ip.isValid(raw)) return network(raw);
	return "shared";
}

// Rolling minutes, no eviction of live counters and no waiting queue.
export class Budget {
	private history = new Map<string, number[]>();
	private active = false;
	constructor(private now = () => performance.now()) {}
	private charge(key: string, max: number, status = 503) {
		const now = this.now();
		for (const [name, times] of this.history) {
			while (times.length && times[0] <= now - 60000) times.shift();
			if (!times.length) this.history.delete(name);
		}
		const times = this.history.get(key) ?? [];
		if (times.length >= max) throw new Failure("Rate limit reached", status);
		if (!times.length && this.history.size >= 128)
			throw new Failure("Busy", 503);
		times.push(now);
		this.history.set(key, times);
	}
	enter(source: string) {
		this.charge(`client:${source}`, 8, 429);
		this.charge("global", 24);
		if (this.active) throw new Failure("Busy", 503);
		this.active = true;
		return () => {
			this.active = false;
		};
	}
	hop(host: string, address?: string) {
		if (address) {
			this.charge(`ip:${network(address)}`, 4);
			return;
		}
		this.charge("outbound", 12);
		this.charge(`host:${host.replace(/\.$/, "")}`, 4);
	}
}
