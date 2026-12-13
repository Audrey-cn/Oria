// Desktop and bot prompts can keep the stdio Host alive after the initial IPC returns.
let users = 0;
let epoch = 0;
export function retainRpeRuntime() {
  users++;
  epoch++;
  let released = false;
  return () => {
    if (!released) users--;
    released = true;
  };
}
export function idleRpeEpoch() {
  return users ? null : epoch;
}
