// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { connect } from "./api";

it("a delayed response from an old stream cannot disconnect its replacement", async () => {
  const streams: Stream[] = [];
  class Stream {
    constructor() { streams.push(this); }
    close = vi.fn();
    onopen?: () => void;
    onerror?: () => void;
  }
  vi.stubGlobal("EventSource", Stream);
  vi.useFakeTimers();
  let fail!: (reason: Error) => void;
  const pending = new Promise<void>((_, reject) => { fail = reject; });
  const sync = vi.fn(async () => {}).mockReturnValueOnce(pending);
  const offline = vi.fn();
  const stop = connect(sync, offline);
  try {
    streams[0]!.onopen!();
    streams[0]!.onerror!();
    await vi.advanceTimersByTimeAsync(801);
    streams[1]!.onopen!();
    await Promise.resolve();
    fail(new Error("The first read failed"));
    await Promise.resolve();
    expect(streams[1]!.close).not.toHaveBeenCalled();
    expect(offline).toHaveBeenLastCalledWith(false);
  } finally {
    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
