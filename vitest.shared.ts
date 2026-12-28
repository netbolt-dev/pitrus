// The limits of every test Vitest runs, in one place (docs/adr/0060). Each configuration takes them, then its own.
export const limits = {
  // A test of a second alone takes ten on a busy machine: past this one, it hangs.
  testTimeout: 30_000,
  hookTimeout: 30_000,
  // In the CI, a test that fails runs once more: when it then passes, the run passes, and the summary that Vitest writes
  // on its page names the test among the unstable ones. On a developer's machine, a failure shows at once.
  retry: process.env.CI ? 1 : 0,
} as const;
