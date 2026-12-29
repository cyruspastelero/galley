/** Longer than this, Galley reports what it could not read instead of waiting. */
const LONGEST_WAIT_MS = 10 * 60_000;
const FIRST_WAIT_MS = 5000;
const REFUSALS_IN_A_ROW = 6;

export interface Waiting {
  /** Tells the reader what is going on. */
  say: (line: string) => void;
  wait?: (ms: number) => Promise<void>;
}

/** Waits as long as Confluence asks when it limits requests. Everything that reads through the same one waits together. */
export class Pace {
  private pause: Promise<unknown> = Promise.resolve();
  /** Requests on their way at the same time are often refused together. That counts once. */
  private round = 0;
  private refusals = 0;
  private isOver = false;

  constructor(private readonly waiting: Waiting) {}

  async run(send: () => Promise<Response>): Promise<Response> {
    for (;;) {
      await this.resumed();
      if (this.isOver) return new Response(null, { status: 429 });
      const { round } = this;
      const response = await send();
      if (response.status !== 429) {
        if (round === this.round) this.refusals = 0; // An answer from before the refusal says nothing about now.
        return response;
      }
      await response.body?.cancel();
      this.refused(response.headers.get("retry-after"), round === this.round);
    }
  }

  private async resumed(): Promise<void> {
    for (let known: unknown; known !== this.pause; ) await (known = this.pause);
  }

  private refused(retryAfter: string | null, isFirst: boolean): void {
    if (isFirst) {
      this.round += 1;
      this.refusals += 1;
    }
    const ms = readWait(retryAfter) ?? FIRST_WAIT_MS * 2 ** (this.refusals - 1);
    if (this.refusals > REFUSALS_IN_A_ROW || ms > LONGEST_WAIT_MS) {
      this.isOver = true;
      return;
    }
    if (isFirst) this.waiting.say(`Confluence asked to wait. Going on in ${Math.ceil(ms / 1000)} seconds.`);
    this.pause = Promise.all([this.pause, (this.waiting.wait ?? sleep)(ms)]);
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => void setTimeout(resolve, ms));

/** The header holds seconds or a date. Null when it says neither. */
function readWait(value: string | null): number | null {
  if (!value) return null;
  const ms = /^\s*\d+\s*$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isNaN(ms) ? null : Math.max(ms, 1000);
}
