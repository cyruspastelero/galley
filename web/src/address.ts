type Leave = () => void;

/** Asks the reader about work that would be lost by leaving. Only one thing at a time can hold the page. */
let asker: ((leave: Leave) => void) | undefined;
let waiting: Leave[] = [];

export const isHeld = () => asker !== undefined;

/** Until it is released, another address asks first, and a doc that moved is followed later. */
export function holdPage(ask: (leave: Leave) => void) {
  asker = ask;
  return () => {
    if (asker !== ask) return;
    asker = undefined;
    const next = waiting;
    waiting = [];
    next.forEach((leave) => leave());
  };
}
export function onceFree(leave: Leave) {
  if (asker) waiting.push(leave);
  else leave();
}

const entry = () => (window as { navigation?: { currentEntry?: { index: number } | null } }).navigation?.currentEntry?.index;
let place = entry();
export const arrived = () => {
  place = entry();
};

/** The browser has already gone to another address. Goes back to where the page still is, and asks. */
export function askToLeave(shown: string) {
  const [wanted, now] = [location.hash, entry()];
  const steps = now === undefined || place === undefined ? 0 : now - place;
  if (steps) {
    // Moving along the history keeps every entry of it, before and after.
    history.go(-steps);
    asker?.(() => history.go(steps));
  } else {
    history.pushState(null, "", shown);
    arrived();
    asker?.(() => {
      location.hash = wanted;
    });
  }
}
