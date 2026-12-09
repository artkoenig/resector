// Stream updates applied at most once a frame: a fast model, or a backlog of tokens in one network read, would
// otherwise rebuild the view once per token without yielding, and the terminal stops answering input and animating.
export const FRAME_MS = 16;

export function perFrame(apply: () => void, ms = FRAME_MS) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    timer = null;
    apply();
  };
  return {
    schedule: () => void (timer ??= setTimeout(run, ms)),
    // What is pending, applied now: the stream has ended.
    flush: () => {
      if (timer === null) return;
      clearTimeout(timer);
      run();
    },
  };
}
