import { createRoot } from "react-dom/client";
import { useState, type FormEvent } from "react";
import type { Feed } from "./core.js";
import "./style.css";
const fields = [
	["url", "Source URL", "https://example.org/news"],
	["xpath_list", "Repeating element", "article or //li"],
	["xpath_item_title", "Title", "//a"],
	["xpath_item_link", "Link", "//a/@href"],
	["xpath_item_image", "Image", "//img/@src"],
	["xpath_item_description", "Description", "//*"],
];
const params = new URLSearchParams(location.search);
function Editor() {
	const [busy, setBusy] = useState(false);
	const [message, status] = useState("");
	const [result, show] = useState<{ feed: Feed; url: string }>();
	async function submit(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const query = new URLSearchParams();
		for (const [key, value] of new FormData(e.currentTarget))
			if (value) query.set(key, String(value));
		setBusy(true);
		show(undefined);
		status("Reading page…");
		try {
			const response = await fetch(`/api/preview?${query}`);
			const data = await response.json();
			if (!response.ok) {
				status(data.error);
				return;
			}
			history.replaceState(null, "", `/?${query}`);
			show({ feed: data, url: `${location.origin}/feed?${query}` });
			status(`${data.items.length} items`);
		} catch {
			status("Could not load preview");
		} finally {
			setBusy(false);
		}
	}
	return (
		<>
			<header>◩　XPathFeed</header>
			<h1>Create an RSS feed</h1>
			<p>Choose a public page and select its articles with XPath or CSS.</p>
			<form
				onSubmit={submit}
				onChange={() => {
					show(undefined);
					status("");
				}}
			>
				<fieldset disabled={busy}>
					{fields.map(([key, name, hint], i) => (
						<label key={key}>
							{name}
							<input
								name={key}
								defaultValue={params.get(key) || ""}
								required={i < 2}
								placeholder={hint}
								maxLength={i ? 512 : 2048}
							/>
						</label>
					))}
				</fieldset>
				<button disabled={busy} type="submit">
					Preview feed →
				</button>
			</form>
			<p role="status">{message}</p>
			{result && (
				<section>
					<h2>{result.feed.title}</h2>
					<input
						aria-label="Feed URL"
						readOnly
						value={result.url}
						onFocus={(e) => e.target.select()}
					/>
					<button
						type="button"
						onClick={async () => {
							try {
								await navigator.clipboard.writeText(result.url);
								status("Copied");
							} catch {
								status("Select the feed URL and copy it manually");
							}
						}}
					>
						Copy URL
					</button>{" "}
					<a href={result.url}>Open RSS</a>
					{result.feed.items.map((i) => (
						<article key={JSON.stringify(i)}>
							<h3>{i.title}</h3>
							<a href={i.link || undefined}>{i.link}</a>
							<p>{i.description}</p>
							<small>{i.image}</small>
						</article>
					))}
				</section>
			)}
		</>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Editor />);
