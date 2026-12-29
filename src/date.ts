export function timestamp(raw: string) {
	const match =
		/^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(
			raw,
		);
	if (!match || raw.endsWith("-00:00")) return;
	const day = new Date(match[1]);
	if (
		!Number.isFinite(day.valueOf()) ||
		!day.toISOString().startsWith(match[1])
	)
		return;
	const instant = new Date(raw);
	if (instant.getUTCFullYear() >= 1000 && instant.getUTCFullYear() <= 9999)
		return instant.toISOString();
}
