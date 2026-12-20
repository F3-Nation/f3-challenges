export function OpeningSoon() {
  return (
    <main className="theme-dark min-h-dvh bg-page text-ink flex items-center justify-center px-6 py-16">
      <div className="w-full max-w-md text-center">
        <p className="text-sm font-semibold text-ink-muted">F3 Muletown</p>
        <h1 className="mt-3 text-5xl font-black uppercase tracking-tight sm:text-6xl">
          Iron Clad
          <span className="block text-accent-ink">2027</span>
        </h1>
        <p className="mt-8 text-2xl font-bold">Opens January 1</p>
        <p className="mt-2 text-ink-muted">
          Runs through March 31, 2027. Logging and the leaderboard open here on
          day one.
        </p>
        <p className="mt-8 border-t border-line pt-6 text-sm text-ink-muted">
          The 2026 challenge has ended. Watch Slack for the 2027 scorecard.
        </p>
      </div>
    </main>
  );
}
