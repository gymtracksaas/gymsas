export interface FormHistoryBrowser {
  push(): void;
  go(delta: number, reason?: "settle"): void | Promise<void>;
  isChanged(): boolean;
  ask(leave: () => void): void;
}

export function createFormHistory({ push, go, isChanged, ask }: FormHistoryBrowser) {
  let duplicated = false;
  let settling = false;
  let leaving = false;

  function leave() {
    if (leaving) return;
    leaving = true;
    const steps = duplicated ? -2 : -1;
    duplicated = false;
    void go(steps);
  }

  return {
    leave,
    isLeaving: () => leaving,
    edited() {
      if (duplicated || settling || leaving || !isChanged()) return;
      duplicated = true;
      push();
    },
    settle() {
      if (!duplicated || leaving) return;
      duplicated = false;
      settling = true;
      return go(-1, "settle");
    },
    traversed(stillOpen: boolean) {
      if (settling) {
        settling = false;
        return;
      }
      if (!stillOpen) return;
      if (leaving) {
        void go(-1);
        return;
      }
      if (!duplicated) return;
      if (isChanged()) {
        push();
        ask(leave);
        return;
      }
      duplicated = false;
      leave();
    },
  };
}
