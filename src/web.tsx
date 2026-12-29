import { createRoot } from "react-dom/client";
import { useState, useEffect, useRef } from "react";
import type { Feed } from "./core.js";
import { candidate, type Outline, type Row } from "./outline.js";

const fields = [
	["url", "Source URL", "取得先 URL", "https://example.org/news"],
	["xpath_list", "Repeating element", "反復要素", "article / //li"],
	["xpath_item_title", "Title", "タイトル", "//a"],
	["xpath_item_link", "Link", "リンク", "//a/@href"],
	["xpath_item_image", "Image", "画像", "//img/@src"],
	["xpath_item_description", "Description", "説明", "//*"],
	["xpath_item_date", "Date", "日時", "//time/@datetime"],
	["xpath_item_author", "Author", "著者", ".byline"],
];
const params = new URLSearchParams(location.search);
function Editor() {
	const [ja, language] = useState(navigator.language.startsWith("ja"));
	const t = (en: string, jp: string) => (ja ? jp : en);
	useEffect(() => {
		document.documentElement.lang = ja ? "ja" : "en";
	}, [ja]);
	const [values, set] = useState(() =>
		fields.map(([key]) => params.get(key) || ""),
	);
	const [format, choose] = useState(params.get("format") || "");
	const [busy, wait] = useState(false);
	const [msg, status] = useState(["", ""]);
	const [index, target] = useState(1);
	const [xpath, syntax] = useState(false);
	const [tree, display] = useState<Outline>();
	const [result, show] = useState<{ feed: Feed; url: string }>();
	const form = useRef<HTMLFormElement>(null);
	const field = fields[index][0]
		.replace(/^xpath_item_/, "")
		.replace("xpath_list", "");
	const attribute = field === "link" || field === "image";
	function change(i: number, v: string) {
		const next = values.with(i, v);
		set(next);
		show(undefined);
		status(["", ""]);
		if (!i) display(undefined);
		else if (tree)
			display({
				...tree,
				total: -1,
				rows: tree.rows.map((r) => ({ ...r, hit: false })),
			});
	}
	async function read(inspect: boolean, row?: Row) {
		if (busy || !form.current?.reportValidity()) return;
		const query = new URLSearchParams();
		fields.forEach(([key], i) => {
			if (values[i]) query.set(key, values[i]);
		});
		if (format) query.set("format", format);
		if (inspect) {
			query.set("field", field);
			if (row && tree) {
				const rule = candidate(tree.rows, row, field, xpath);
				query.set(fields[index][0], rule);
			}
		}
		wait(true);
		show(undefined);
		status(["Reading page…", "読み込み中…"]);
		try {
			const response = await fetch(
				`/api/${inspect ? "outline" : "preview"}?${query}`,
			);
			const data = await response.json();
			if (!response.ok) {
				status(
					data.error?.startsWith("Atom")
						? [
								"Atom requires items with dates and authors",
								"Atom は全記事に日時と著者が必要です（0 件不可）",
							]
						: response.status === 422
							? data.error.includes("limit")
								? ["Extraction limit exceeded", "抽出上限を超えました"]
								: ["Invalid selector or document", "式または文書が無効です"]
							: response.status === 400
								? ["Check URL and selectors", "URL と式を確認してください"]
								: ["Fetch failed or server busy", "取得失敗またはサーバー混雑"],
				);
				return;
			}
			if (inspect) {
				display(data);
				if (row) {
					if (
						!data.rows.some(
							(r: Row) =>
								r.id === row.id &&
								r.hit &&
								r.tag === row.tag &&
								r.label === row.label,
						)
					) {
						status([
							"Choose the first matching field inside a repeated item, or refine manually.",
							"反復要素内の最初の一致を選ぶか、式を手入力してください。",
						]);
						display({
							...data,
							total: -1,
							rows: data.rows.map((r: Row) => ({ ...r, hit: false })),
						});
						return;
					}
					set(values.with(index, query.get(fields[index][0]) || ""));
				}
				status(["", ""]);
			} else {
				history.replaceState(null, "", `/?${query}`);
				show({
					feed: data,
					url: `${response.headers.get("X-Xpf-Origin") === "https://xpathfeed.com" ? "https://xpathfeed.com" : location.origin}/feed?${query}`,
				});
				status([`${data.items.length} items`, `${data.items.length} 件`]);
			}
		} catch {
			status(["Could not load preview", "プレビュー取得失敗"]);
		} finally {
			wait(false);
		}
	}
	return (
		<>
			<header>
				◩　XPathFeed{" "}
				<select
					aria-label="Language / 言語"
					value={ja ? "ja" : "en"}
					onChange={(e) => language(e.target.value === "ja")}
				>
					<option value="en">English</option>
					<option value="ja">日本語</option>
				</select>
			</header>
			<h1>{t("Create a feed", "フィードを作成")}</h1>
			<p>
				{t(
					"Enter a public URL. Inspect the page and choose a repeating element, then select fields within it. You can also type CSS or XPath directly.",
					"公開 URL を入力し、ページを調べて反復要素、その中の各項目の順に選びます。CSS・XPath の直接入力もできます。",
				)}
			</p>
			<form
				ref={form}
				onSubmit={(e) => {
					e.preventDefault();
					read(false);
				}}
			>
				<fieldset disabled={busy}>
					<label>
						{t("Format", "形式")}
						<select
							name="format"
							value={format || "rss"}
							onChange={(e) => {
								choose(e.target.value);
								show(undefined);
								status(["", ""]);
							}}
						>
							<option value="rss">RSS 2.0</option>
							<option value="atom">Atom</option>
							<option value="json">JSON Feed</option>
						</select>
					</label>
					{fields.map(([key, en, jp, hint], i) => (
						<label key={key}>
							{t(en, jp)}
							<input
								name={key}
								required={!i}
								maxLength={i ? 512 : 2048}
								placeholder={hint}
								value={values[i]}
								onChange={(e) => change(i, e.target.value)}
							/>
						</label>
					))}
				</fieldset>
				<div className="tools">
					<label>
						{t("Pick", "選択先")}{" "}
						<select
							disabled={busy}
							value={index}
							onChange={(e) => {
								target(Number(e.target.value));
								change(index, values[index]);
							}}
						>
							{fields.slice(1).map(([k, en, jp], i) => (
								<option key={k} value={i + 1}>
									{t(en, jp)}
								</option>
							))}
						</select>
					</label>
					<select
						aria-label={t("Syntax", "構文")}
						disabled={busy || attribute}
						value={attribute || xpath ? "XPath" : "CSS"}
						onChange={(e) => syntax(e.target.value === "XPath")}
					>
						<option>CSS</option>
						<option>XPath</option>
					</select>
					<button type="button" disabled={busy} onClick={() => read(true)}>
						{t("Inspect page", "ページを調べる")}
					</button>
				</div>
				<p role="status">
					{t(msg[0], msg[1])}{" "}
					{tree &&
						tree.total >= 0 &&
						(values[1] || tree.total > 0) &&
						t(`${tree.total} matches`, `${tree.total} 件一致`)}{" "}
					{tree?.truncated && t("Partial display", "一部省略")}
				</p>
				{tree && (
					<div className="tree">
						{tree.rows.map((r) => (
							<button
								type="button"
								key={r.id}
								aria-pressed={r.hit}
								aria-disabled={
									busy ||
									(!values[1] && index > 1) ||
									(field === "link" && !r.href) ||
									(field === "image" && !r.src)
								}
								onClick={(e) => {
									if (e.currentTarget.getAttribute("aria-disabled") === "false")
										read(true, r);
								}}
							>
								{r.hit ? "✓ " : ""}
								{r.tag}
								{r.token && `.${r.token}`}
								{r.href && " @href"}
								{r.src && " @src"}　{r.label}
							</button>
						))}
					</div>
				)}
				<button disabled={busy || !values[1]} type="submit">
					{t("Preview feed →", "フィードを確認 →")}
				</button>
			</form>
			{result && (
				<section>
					<h2>{result.feed.title}</h2>
					<input
						aria-label={t("Feed URL", "フィード URL")}
						readOnly
						value={result.url}
						onFocus={(e) => e.target.select()}
					/>
					<button
						type="button"
						onClick={async () => {
							try {
								await navigator.clipboard.writeText(result.url);
								status(["Copied", "コピーしました"]);
							} catch {
								status(["Copy manually", "手動でコピーしてください"]);
							}
						}}
					>
						{t("Copy URL", "URL をコピー")}
					</button>{" "}
					<a href={result.url}>{t("Open feed", "フィードを開く")}</a>
					{result.feed.items.map((i) => (
						<article key={JSON.stringify(i)}>
							<h3>{i.title}</h3>
							{i.link}
							<div>
								{i.date} {i.author}
							</div>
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
