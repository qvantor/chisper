// m:ss of a time in seconds (rounded down: a clip of 16.7 s ends at 0:16)
export const clock = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

// m:ss.t of a time in seconds (rounded down to a tenth): the time of a short sound (a sound effect of half a second
// is 0:00 in whole seconds)
export const tenthsClock = (seconds: number) => {
  const tenths = Math.max(0, Math.floor(seconds * 10 + 1e-9));
  return `${clock(tenths / 10)}.${tenths % 10}`;
};
