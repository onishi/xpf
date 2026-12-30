// Runs for a moment inside the browser's network namespace. It opens a listening
// socket there and hands it to the proxy outside, so no bridge has to stay in the
// sandbox and no path to the proxy exists in it.
import net from "node:net";
const port = Number(process.argv[2]);
const deadline = Date.now() + 3000;
function open() {
	const server = net.createServer({ pauseOnConnect: true });
	server.on("error", (error) => {
		// The loopback interface may still be coming up.
		if (error.code === "EADDRNOTAVAIL" && Date.now() < deadline)
			setTimeout(open, 20);
		else {
			console.error(error.message);
			process.exit(1);
		}
	});
	server.listen({ port, host: "127.0.0.1" }, () =>
		process.send("listening", server, () => process.exit(0)),
	);
}
open();
