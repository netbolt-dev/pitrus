// Loaded before a server of the end-to-end tests (node --import ./e2e/while-parent-lives.ts <server.js>): ends the
// server once the process that started it is gone. Playwright stops its servers when it ends or is interrupted, but
// not when it is killed, as by turbo stopping a task when another fails: they would then outlive it and keep their
// ports. The server is told to end (SIGTERM), then killed if it does not.

const parent = process.ppid;
const watch = setInterval(() => {
  if (process.ppid !== parent) {
    clearInterval(watch);
    process.kill(process.pid, "SIGTERM");
    setTimeout(() => process.exit(1), 5_000).unref();
  }
}, 1_000).unref();
