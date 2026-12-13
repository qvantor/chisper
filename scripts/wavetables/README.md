# The library of the wavetables

`assets/wavetables/manifest.json` is the library: its categories in their order, the tables of each by name. The
files are in the bucket of the tables as `<category label>/<name>.wav` with its `order.json` (the order of the
select: the categories as the manifest has them, the tables of each by key); they are not in the repository.

## Layout

A category is a folder of the bucket and a level of the select of an oscillator; a preset keeps the path of its
table, `['Analog', 'Analog/Saw Ladder 1.wav']`: two levels, as a noise has. A table goes where someone looking for
its sound would look: by what it sounds like, not by how it was made (an FM brass is in Brass & Wind); a sound that
is an instrument goes to the instrument.

A slug never changes and the list only grows. A label is a folder: a changed label, as a renamed table, moves the
tables of every preset that plays them (`scripts/presets/retable.mjs`, a map of the old keys to the new ones). A new
category goes last, once 8 to 10 tables wait for it; thought of: Noise, Drums & Percussion, Hardware.

## Names

`manifest.mjs` checks them (`manifestErrors`):

- Title Case, letters, digits, spaces, `'` and `-`, 28 characters at most, unique in the whole library (any case).
- No maker, model or product.
- Never the name of a table of another library: `add.mjs --taken=<folder>` refuses a name of the same letters
  (digits and tags left out) as a `.wav` of that folder.
- In Basic and Analog the first word is the shape or the family: Saw, Square, Pulse, PWM, Sine, Triangle, Sync
  (`Saw Ladder 1`, `PWM Circling`): the select lists a folder by name, so a family stands together. A morph says
  where it goes (`Sine Swells to Square`); a table of no one shape keeps a name of its own.
- The category is not repeated in the name unless it says what it is (`Trumpet 2` in Brass & Wind).
- A series is numbered `Name 1`, `Name 2`… (no leading zero).

## Adding a table

1. The file: mono 32-bit float WAV, frames of 2048 samples, 256 at most, a `clm ` chunk for a morph mark.
2. `node scripts/wavetables/add.mjs <file.wav> --category=<slug> --name="<Name>" [--taken=<folder>]`: the file and
   the name checked, the table normalized (below; `--as-is` keeps its level) and written with its tags (`tags.mjs`: its name, Chisper, the link of the synth and the
   cover of an exported clip, before data; fmt, clm and data as they are) to `tmp/wavetables/`, its name into the
   manifest.
   A table is at a peak of 0 dBFS, as the tables of a factory library are: one gain for the whole table, its
   loudest frame at 1, the frames as loud to each other as they were (`normalized` of `tags.mjs`).
   `node scripts/wavetables/normalize.mjs [--from=tmp/wavetables] [--apply]` does it to the tables of a folder in
   place (a dry run unless `--apply`; never to those of `AS_IS` of `manifest.mjs`: Basic Shapes, which most presets
   play, stays bit for bit). A new level of a table is a new level of every preset that plays it.
3. `node scripts/wavetables/upload.mjs [--delete] [--apply]`: the tables of `tmp/wavetables/` the bucket hasn't or
   has other bytes of, and `order.json`. A dry run unless `--apply`; it writes to the bucket the site plays from.
   The list of the synth shows a new table after a deploy or within a day (the CDN).
