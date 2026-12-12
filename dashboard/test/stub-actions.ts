import type { Actions } from '../src/actions';

/** Owner actions that do nothing, for rendering tests. */
export const STUB_ACTIONS: Actions = {
  setPaused: async () => {}, boost: async () => new Date(), endBoost: async () => {}, setCap: async () => {},
  file: async () => 1, post: async () => 1, setFocus: async () => {}, setMaxConcurrent: async () => {},
  runRoutine: async () => 1, doNext: async () => {},
};
