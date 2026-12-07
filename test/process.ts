// Whether a process still runs, for tests that check a kill: a zombie counts as gone.
// In a container whose PID 1 does not reap orphans, a killed orphan stays a zombie for good, and `kill(pid, 0)` still finds it.
export const running = (pid: number) => {
  const { stdout } = Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(pid)]);
  const stat = stdout.toString().trim();
  return stat !== '' && !stat.startsWith('Z');
};
